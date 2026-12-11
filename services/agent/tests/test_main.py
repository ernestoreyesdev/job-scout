import base64
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast

import httpx
import pytest
from fastapi import BackgroundTasks, HTTPException
from fastapi.routing import APIRoute
from pydantic import ValidationError

from app import main
from app.agents.orchestrator import ImportResult, SearchResult
from app.agents.schemas import CompanyNameRequest, GapAnalysis, GapItem, JobHeading, SearchRule, SkillAnswer
from app.auth import CurrentUser, admin_user
from app.db import Rest, check
from app.runs import RUN_FAILED
from app.sources.base import CompanyNotFound, Posting
from tests.fakes import fake_settings


class FakeRest(Rest):
    def __init__(self, conflict: bool = False, run_status: str = "queued"):
        self.conflict = conflict
        self.run_status = run_status
        self.updates: list[tuple[str, dict[str, str], dict[str, Any]]] = []
        self.inserts: list[tuple[str, Any]] = []

    def update(self, table: str, filters: dict[str, str], patch: dict[str, Any]) -> list[dict[str, Any]]:
        self.updates.append((table, filters, patch))
        wanted = filters.get("status")
        if wanted and self.run_status not in wanted.removeprefix("eq.").removeprefix("in.(").rstrip(")").split(","):
            return []
        self.run_status = patch.get("status", self.run_status)
        return [patch]

    def insert(self, table: str, rows: Any, on_conflict: str | None = None, select: str | None = None) -> list[dict[str, Any]]:
        if self.conflict:
            response = httpx.Response(
                409,
                request=httpx.Request("POST", "http://db/rest/v1/agent_runs"),
                text='{"message":"duplicate key value violates unique constraint \\"agent_runs_one_active_per_user\\""}',
            )
            check(response)
        self.inserts.append((table, rows))
        return [{"id": "run-1"}]


def start(monkeypatch: pytest.MonkeyPatch, db: FakeRest) -> dict[str, str]:
    monkeypatch.setattr(main, "user_db", lambda settings, token: db)
    user = fake_user(id="user-1", access_token="token")
    return main.start_search(SearchRule(keywords=["engineer"]), user, fake_settings(), BackgroundTasks())


def test_starting_a_search_first_fails_runs_older_than_the_limit(monkeypatch: pytest.MonkeyPatch):
    db = FakeRest()

    assert start(monkeypatch, db) == {"run_id": "run-1"}

    [(table, filters, patch)] = db.updates
    assert table == "agent_runs" and filters["status"] == "in.(queued,running)"
    assert filters["created_at"].startswith("lt.")
    assert patch["status"] == "failed" and patch["error"] == "Stopped after running for more than 10 minutes."
    assert patch["error_code"] == "timed_out"


def test_a_second_search_while_one_runs_is_refused(monkeypatch: pytest.MonkeyPatch):
    with pytest.raises(HTTPException) as refused:
        start(monkeypatch, FakeRest(conflict=True))

    assert refused.value.status_code == 409
    assert refused.value.detail == "A search is already running. Wait for it to finish."


def test_summary_says_how_many_jobs_were_added_without_internal_counts():
    scored_all = SearchResult(found=900, matched=12, scored=10, failed=0, kept=10)
    unscored = SearchResult(found=90, matched=8, scored=0, failed=0, kept=1)
    nothing_new = SearchResult(found=90, matched=8, scored=0, failed=0)
    no_match = SearchResult(found=90, matched=0, scored=0, failed=0)

    assert main.summarize(scored_all) == "Added 10 jobs."
    assert main.summarize(unscored) == "Added the 1 newest job."
    assert main.summarize(nothing_new) == "No new jobs: every match is already on your list."
    assert main.summarize(no_match) == "No jobs match your search."


class RunRest(FakeRest):
    def select(self, table: str, params: dict[str, str]) -> list[dict[str, Any]]:
        if table == "api_credentials":
            return [{"ciphertext": "secret"}]
        return [{"id": "resume-1", "text": "Python developer."}]


def test_a_company_that_isnt_found_fails_with_its_error_code(monkeypatch: pytest.MonkeyPatch):
    db = RunRest()
    monkeypatch.setattr(main, "user_db", lambda settings, token: db)
    monkeypatch.setattr(main, "service_db", lambda settings: db)
    monkeypatch.setattr(main, "decrypt", lambda ciphertext, key: "key")

    def not_found(**kwargs: Any) -> SearchResult:
        raise CompanyNotFound("Couldn't find job listings for Publix.")

    monkeypatch.setattr(main, "orchestrate_search", not_found)
    settings = fake_settings(agent_encryption_key="k")

    main.run_search("run-1", SearchRule(company="Publix", keywords=["engineer"]), fake_user(id="u", access_token="t"), settings)

    final = db.updates[-1][2]
    assert (final["status"], final["error_code"]) == ("failed", "company_not_found")
    assert final["error"] == "Couldn't find job listings for Publix."


def test_summary_says_when_a_company_has_no_open_jobs():
    result = SearchResult(found=0, matched=0, scored=0, failed=0, company="Publix")

    assert main.summarize(result) == "Found Publix, but it has no open jobs listed."


def test_summary_says_how_many_of_the_scored_jobs_were_kept():
    result = SearchResult(found=300, matched=40, scored=20, failed=0, kept=10)

    assert main.summarize(result) == "Added your 10 best-matching jobs."


def test_import_summary_names_companies_with_no_open_jobs():
    result = ImportResult(added=["Acme", "Boeing"], existing=1, not_found=["Nowhere"], empty=["Boeing"])

    assert main.summarize_import(result) == (
        "Added 2 companies, Boeing has no open jobs listed, 1 already in the directory, couldn't find Nowhere."
    )


class JobRest(FakeRest):
    """Answers selects for one application, the user's key and primary resume."""

    def __init__(self, application: dict[str, Any] | None):
        super().__init__()
        self.application = application

    def select(self, table: str, params: dict[str, str]) -> list[dict[str, Any]]:
        if table == "applications":
            return [self.application] if self.application else []
        if table == "api_credentials":
            return [{"ciphertext": "secret"}]
        if table == "skills":
            return [{"name": "Kubernetes"}]
        return [{"text": "Python developer, 8 years."}]


def call_job_endpoint(monkeypatch: pytest.MonkeyPatch, endpoint: Any, db: JobRest, **fakes: Any) -> dict[str, Any]:
    monkeypatch.setattr(main, "user_db", lambda settings, token: db)
    monkeypatch.setattr(main, "service_db", lambda settings: db)
    monkeypatch.setattr(main, "decrypt", lambda ciphertext, key: "key")
    monkeypatch.setattr(main, "make_client", lambda key: None)
    for name, fake in fakes.items():
        monkeypatch.setattr(main, name, fake)
    settings = fake_settings(agent_encryption_key="k", analysis_model="claude-haiku-5-5")
    return endpoint("app-1", fake_user(id="u", access_token="t"), settings)


POSTING = {
    "source": "lever",
    "board": "acme",
    "external_id": "1",
    "title": "Backend Engineer",
    "company": "Acme",
    "location": "Remote",
    "url": "https://example.com/1",
    "description": "Python and Postgres.",
    "posted_at": None,
}


def test_gap_analysis_is_saved_on_the_application(monkeypatch: pytest.MonkeyPatch):
    analysis = GapAnalysis(
        covered=[GapItem(requirement="Python", evidence="8 years of Python", suggestion="Lead with it.")],
        weak=[],
        missing=[GapItem(requirement="Postgres", evidence="", suggestion="Mention SQL work the resume shows.")],
    )
    db = JobRest({"id": "app-1", "posting": POSTING})

    seen: list[list[str]] = []

    def analyze(client: Any, model: str, resume: str, posting: Posting, skills: list[str]) -> GapAnalysis:
        seen.append(skills)
        return analysis

    result = call_job_endpoint(monkeypatch, main.post_gap_analysis, db, analyze_gaps=analyze)

    assert result["gap_analysis"] == analysis.model_dump() and seen == [["Kubernetes"]]
    [(table, filters, patch)] = db.updates
    assert (table, filters) == ("applications", {"id": "eq.app-1"})
    assert patch["gap_analysis"] == analysis.model_dump() and patch["gap_analyzed_at"]


def test_gap_analysis_of_someone_elses_job_is_not_found(monkeypatch: pytest.MonkeyPatch):
    with pytest.raises(HTTPException) as missing:
        call_job_endpoint(monkeypatch, main.post_gap_analysis, JobRest(None))

    assert missing.value.status_code == 404


def test_stopping_a_run_marks_it_stopped_only_while_it_is_unfinished(monkeypatch: pytest.MonkeyPatch):
    db = FakeRest(run_status="running")
    monkeypatch.setattr(main, "user_db", lambda settings, token: db)
    user = fake_user(id="user-1", access_token="token")

    assert main.stop_run("run-1", user, fake_settings()) == {"status": "stopped"}
    [(table, filters, patch)] = db.updates
    assert table == "agent_runs" and filters == {"id": "eq.run-1", "status": "in.(queued,running)", "select": "id"}
    assert patch["status"] == "stopped" and patch["progress"] == "Stopped." and patch["finished_at"]

    with pytest.raises(HTTPException) as finished:
        main.stop_run("run-1", user, fake_settings())
    assert finished.value.status_code == 409


def test_a_stopped_search_halts_at_its_next_progress_update_and_keeps_its_status(monkeypatch: pytest.MonkeyPatch):
    db = RunRest()
    monkeypatch.setattr(main, "user_db", lambda settings, token: db)
    monkeypatch.setattr(main, "service_db", lambda settings: db)
    monkeypatch.setattr(main, "decrypt", lambda ciphertext, key: "key")
    reached: list[str] = []

    def search(**kwargs: Any) -> SearchResult:
        kwargs["report"]("Checking 5 companies…")
        db.run_status = "stopped"
        kwargs["report"]("Scoring 3 jobs…")
        reached.append("after stop")
        raise AssertionError("kept running after a stop")

    monkeypatch.setattr(main, "orchestrate_search", search)

    main.run_search("run-1", SearchRule(keywords=["engineer"]), fake_user(id="u", access_token="t"), fake_settings(agent_encryption_key="k"))

    assert reached == [] and db.run_status == "stopped"
    final = db.updates[-1]
    assert final[1] == {"id": "eq.run-1"} and set(final[2]) == {"usage", "timings"}


def test_summary_mentions_the_min_score():
    kept = SearchResult(found=300, matched=40, scored=20, failed=0, kept=3, min_score=70)
    none = SearchResult(found=300, matched=40, scored=20, failed=0, kept=0, min_score=70)

    assert main.summarize(kept) == "Added 3 jobs scoring 70 or higher."
    assert main.summarize(none) == "No new jobs scored 70 or higher."


def test_admin_endpoints_refuse_users_without_the_admin_role():
    from app.auth import admin_user

    with pytest.raises(HTTPException) as refused:
        admin_user(fake_user(id="u", access_token="t", admin=False))
    assert refused.value.status_code == 403

    admin = fake_user(id="u", access_token="t", admin=True)
    assert admin_user(admin) is admin


class KeyRest(Rest):
    def __init__(self, personal: bool, shared: bool):
        self.personal, self.shared = personal, shared

    def select(self, table: str, params: dict[str, str]) -> list[dict[str, Any]]:
        if table == "api_credentials":
            return [{"ciphertext": "personal"}] if self.personal else []
        return [{"ciphertext": "shared"}] if self.shared else []


def test_runs_use_the_users_key_then_the_shared_key_then_the_setting(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(main, "decrypt", lambda ciphertext, key: f"{ciphertext}-key")
    settings = fake_settings(agent_encryption_key="k", anthropic_api_key="env-key")

    assert main.anthropic_key(KeyRest(personal=True, shared=True), "u", settings) == "personal-key"
    assert main.anthropic_key(KeyRest(personal=False, shared=True), "u", settings) == "shared-key"
    assert main.anthropic_key(KeyRest(personal=False, shared=False), "u", settings) == "env-key"


def test_a_finished_search_records_how_many_jobs_it_added(monkeypatch: pytest.MonkeyPatch):
    db = RunRest()
    monkeypatch.setattr(main, "user_db", lambda settings, token: db)
    monkeypatch.setattr(main, "service_db", lambda settings: db)
    monkeypatch.setattr(main, "decrypt", lambda ciphertext, key: "key")
    result = SearchResult(found=300, matched=40, scored=20, failed=0, kept=10)
    monkeypatch.setattr(main, "orchestrate_search", lambda **kwargs: result)

    main.run_search("run-1", SearchRule(keywords=["engineer"]), fake_user(id="u", access_token="t"), fake_settings(agent_encryption_key="k"))

    final = db.updates[-1][2]
    assert (final["status"], final["jobs_added"]) == ("done", 10)


def fake_user(**fields: Any) -> CurrentUser:
    return cast(CurrentUser, SimpleNamespace(**fields))


def test_an_unexpected_failure_shows_a_plain_message_and_keeps_the_error_for_the_admin(monkeypatch: pytest.MonkeyPatch):
    db = RunRest()
    monkeypatch.setattr(main, "user_db", lambda settings, token: db)
    monkeypatch.setattr(main, "service_db", lambda settings: db)
    monkeypatch.setattr(main, "decrypt", lambda ciphertext, key: "key")

    def broken(**kwargs: Any) -> SearchResult:
        raise ValueError("Could not load model BAAI/bge-small-en-v1.5 from any source.")

    monkeypatch.setattr(main, "orchestrate_search", broken)
    settings = fake_settings(agent_encryption_key="k")

    main.run_search("run-1", SearchRule(keywords=["engineer"]), fake_user(id="u", access_token="t"), settings)

    assert db.updates[-1][2]["error"] == RUN_FAILED["search"]
    assert ("run_errors", {"run_id": "run-1", "detail": "ValueError: Could not load model BAAI/bge-small-en-v1.5 from any source."}) in db.inserts


class OutsideRest(FakeRest):
    """Tables as lists of rows; select matches eq and neq filters, on the embedded posting too, and insert assigns ids."""

    def __init__(self, **tables: list[dict[str, Any]]):
        super().__init__()
        self.tables = {"postings": [], "companies": [], "applications": [], "application_events": [], **tables}

    def select(self, table: str, params: dict[str, str]) -> list[dict[str, Any]]:
        rows = self.tables[table]
        if "posting:postings" in params.get("select", ""):
            postings = {posting["id"]: posting for posting in self.tables["postings"]}
            rows = [{**row, "posting": postings[row["posting_id"]]} for row in rows]
        return [row for row in rows if all(matches(row, key, value) for key, value in params.items())]

    def insert(self, table: str, rows: Any, on_conflict: str | None = None, select: str | None = None) -> list[dict[str, Any]]:
        row = {"id": f"{table}-{len(self.tables[table]) + 1}", **rows}
        self.tables[table].append(row)
        self.inserts.append((table, rows))
        if table == "applications":
            self.tables["application_events"].append({"id": "event-1", "application_id": row["id"], "status": row["status"]})
        return [row]


def matches(row: dict[str, Any], key: str, value: str) -> bool:
    target = row.get("posting", {}).get(key.removeprefix("posting.")) if key.startswith("posting.") else row.get(key)
    if value.startswith("eq."):
        return str(target) == value.removeprefix("eq.")
    if value.startswith("neq."):
        return str(target) != value.removeprefix("neq.")
    return True


def add_outside(monkeypatch: pytest.MonkeyPatch, db: OutsideRest, **job: Any) -> dict[str, str]:
    monkeypatch.setattr(main, "user_db", lambda settings, token: db)
    monkeypatch.setattr(main, "service_db", lambda settings: db)
    return main.add_outside_job(
        main.OutsideJob(**job), fake_user(id="user-1", access_token="t"), fake_settings(analysis_model="m"), BackgroundTasks()
    )


RAMP_JOB = "https://jobs.ashbyhq.com/ramp/939892e5-5273-4bfc-8c41-a6c51cabb228"


def ramp_posting() -> Posting:
    return Posting(
        source="ashby",
        board="ramp",
        external_id="939892e5-5273-4bfc-8c41-a6c51cabb228",
        title="Software Engineer, Backend",
        company="Ramp",
        location="Remote (US)",
        url=RAMP_JOB,
        description="Build payments.",
        posted_at=None,
    )


def test_an_outside_job_already_saved_is_added_as_applied_on_the_day_given(monkeypatch: pytest.MonkeyPatch):
    db = OutsideRest(
        postings=[{"id": "posting-1", "url": RAMP_JOB, "title": "Software Engineer, Backend", "company": "Ramp"}],
        companies=[{"source": "ashby", "board": "ramp", "name": "Ramp"}],
    )

    result = add_outside(monkeypatch, db, url=f"{RAMP_JOB}?departmentId=x", applied_on="2026-11-10")

    [(_, application)] = [insert for insert in db.inserts if insert[0] == "applications"]
    assert application == {"user_id": "user-1", "posting_id": "posting-1", "status": "applied", "in_tracker": False, "added_by": "user"}
    assert ("application_events", {"id": "eq.event-1"}, {"changed_at": "2026-11-10"}) in db.updates
    assert result == {"application_id": "applications-1"}


def test_an_outside_job_not_saved_is_read_from_its_board(monkeypatch: pytest.MonkeyPatch):
    db = OutsideRest(companies=[{"source": "ashby", "board": "ramp", "name": "Ramp"}])
    monkeypatch.setattr(main, "fetch_live", lambda source, board, company: [ramp_posting()])

    add_outside(monkeypatch, db, url=RAMP_JOB)

    [saved] = db.tables["postings"]
    assert (saved["source"], saved["external_id"], saved["title"]) == ("ashby", ramp_posting().external_id, "Software Engineer, Backend")


def test_an_outside_job_with_an_unreadable_link_needs_a_title_company_and_description(monkeypatch: pytest.MonkeyPatch):
    db = OutsideRest()

    with pytest.raises(main.CodedError) as refused:
        add_outside(monkeypatch, db, url="https://careers.example.com/jobs/42")
    assert (refused.value.status_code, refused.value.code) == (422, main.JOB_LINK_UNREADABLE)
    with pytest.raises(main.CodedError) as refused:
        add_outside(monkeypatch, db, url="https://careers.example.com/jobs/42", title="Engineer", company="Example")
    assert (refused.value.status_code, refused.value.code) == (422, main.JOB_LINK_UNREADABLE)

    add_outside(
        monkeypatch, db, url="https://careers.example.com/jobs/42", title="Engineer", company="Example", description="Builds things."
    )
    [saved] = db.tables["postings"]
    assert (saved["source"], saved["title"], saved["company"], saved["url"], saved["description"]) == (
        "manual",
        "Engineer",
        "Example",
        "https://careers.example.com/jobs/42",
        "Builds things.",
    )


def test_an_outside_job_already_on_the_tracker_moves_to_its_status(monkeypatch: pytest.MonkeyPatch):
    db = OutsideRest(
        postings=[{"id": "posting-1", "url": RAMP_JOB}],
        applications=[{"id": "application-1", "posting_id": "posting-1", "status": "new"}],
        companies=[{"source": "ashby", "board": "ramp", "name": "Ramp"}],
    )

    add_outside(monkeypatch, db, url=RAMP_JOB, status="interviewing")

    assert not [insert for insert in db.inserts if insert[0] == "applications"]
    patches = [patch for table, _, patch in db.updates if table == "applications"]
    assert patches == [{"status": "applied"}, {"status": "interviewing"}]


def test_a_rescore_saves_which_page_it_scores(monkeypatch: pytest.MonkeyPatch):
    db = FakeRest()
    monkeypatch.setattr(main, "user_db", lambda settings, token: db)
    background = BackgroundTasks()

    main.start_rescore(main.RescoreRequest(scope="jobs"), fake_user(id="user-1", access_token="t"), fake_settings(), background)

    assert ("agent_runs", {"user_id": "user-1", "kind": "rescore", "input": {"scope": "jobs", "application_id": None}}) in db.inserts
    [task] = background.tasks
    assert task.args[1] == main.RescoreRequest(scope="jobs")


class AccountRest(Rest):
    def __init__(self, fail_files: bool = False):
        self.fail_files = fail_files
        self.calls: list[tuple[str, ...]] = []

    def delete_folder(self, bucket: str, folder: str, page: int = 1000) -> None:
        if self.fail_files:
            raise RuntimeError("storage down")
        self.calls.append(("files", bucket, folder))

    def rpc(self, function: str, args: dict[str, Any]) -> Any:
        self.calls.append(("rpc", function, args["target"]))


def test_deleting_an_account_removes_its_files_then_the_account(monkeypatch: pytest.MonkeyPatch):
    db = AccountRest()
    monkeypatch.setattr(main, "service_db", lambda settings: db)

    main.delete_account(fake_user(id="u", access_token="t", admin=False), fake_settings())

    assert db.calls == [("files", "resumes", "u"), ("rpc", "delete_account", "u")]


def test_an_account_whose_files_cant_be_deleted_is_kept(monkeypatch: pytest.MonkeyPatch):
    db = AccountRest(fail_files=True)
    monkeypatch.setattr(main, "service_db", lambda settings: db)

    with pytest.raises(RuntimeError):
        main.delete_account(fake_user(id="u", access_token="t", admin=False), fake_settings())
    assert db.calls == []


def test_an_admin_account_cant_be_deleted(monkeypatch: pytest.MonkeyPatch):
    db = AccountRest()
    monkeypatch.setattr(main, "service_db", lambda settings: db)

    with pytest.raises(HTTPException) as refused:
        main.delete_account(fake_user(id="u", access_token="t", admin=True), fake_settings())
    assert refused.value.status_code == 403 and db.calls == []


def test_an_outside_job_tracked_from_another_source_moves_instead_of_being_added(monkeypatch: pytest.MonkeyPatch):
    hn = {
        "id": "hn-1",
        "source": "hackernews",
        "url": "https://news.ycombinator.com/item?id=1",
        "title": "Sr Software Engineer, Backend",
        "company": "Ramp",
    }
    board = {"id": "board-1", "source": "ashby", "url": RAMP_JOB, "title": "Senior Software Engineer Backend", "company": "Ramp"}
    db = OutsideRest(
        postings=[hn, board],
        applications=[{"id": "app-1", "posting_id": "hn-1", "status": "new", "in_tracker": True}],
        companies=[{"source": "ashby", "board": "ramp", "name": "Ramp"}],
    )

    result = add_outside(monkeypatch, db, url=RAMP_JOB, status="applied")

    assert result == {"application_id": "app-1"}
    assert not [insert for insert in db.inserts if insert[0] == "applications"]
    assert ("applications", {"id": "eq.app-1"}, {"status": "applied"}) in db.updates


def test_a_workday_link_in_another_form_finds_its_job_on_the_board(monkeypatch: pytest.MonkeyPatch):
    db = OutsideRest(companies=[{"source": "workday", "board": "geaerospace.wd5/ge_externalsite", "name": "GE Aerospace"}])
    slug = "Sr-Staff-Applications-Operations-Engineer---Engineering-Tools-Automation---AI-Ops_R5042209-2"
    listed = Posting(
        source="workday",
        board="geaerospace.wd5/ge_externalsite",
        external_id=f"/job/Evendale/{slug}",
        title="Sr Staff Applications Operations Engineer",
        company="GE Aerospace",
        location="Evendale",
        url=f"https://geaerospace.wd5.myworkdayjobs.com/ge_externalsite/job/Evendale/{slug}",
        description="",
        posted_at=None,
    )
    monkeypatch.setattr(main, "fetch_live", lambda source, board, company: [listed])

    add_outside(monkeypatch, db, url=f"https://geaerospace.wd5.myworkdayjobs.com/en-US/GE_ExternalSite/details/{slug}")

    [saved] = db.tables["postings"]
    assert (saved["source"], saved["external_id"]) == ("workday", listed.external_id)


def test_a_rescore_that_scores_one_job_names_it(monkeypatch: pytest.MonkeyPatch):
    db = RunRest()
    monkeypatch.setattr(main, "user_db", lambda settings, token: db)
    monkeypatch.setattr(main, "service_db", lambda settings: db)
    monkeypatch.setattr(main, "decrypt", lambda ciphertext, key: "key")
    monkeypatch.setattr(main, "orchestrate_rescore", lambda **kwargs: [ramp_posting()])

    main.run_rescore("run-1", main.RescoreRequest(scope="jobs"), fake_user(id="u", access_token="t"), fake_settings(agent_encryption_key="k"))

    final = db.updates[-1][2]
    assert (final["status"], final["progress"]) == ("done", "Scored Software Engineer, Backend at Ramp against your current resume.")


def test_a_run_without_an_anthropic_key_tells_the_user_and_alerts_the_admin_once_a_day(monkeypatch: pytest.MonkeyPatch):
    db = RunRest()
    alerts: list[tuple[str, str | None]] = []
    monkeypatch.setattr(main, "user_db", lambda settings, token: db)
    monkeypatch.setattr(main, "service_db", lambda settings: db)
    monkeypatch.setattr(main, "anthropic_key", lambda service, user_id, settings: None)
    monkeypatch.setattr(main, "alert_admin", lambda settings, subject, lines, key=None: alerts.append((subject, key)) or True)

    main.run_rescore("run-1", main.RescoreRequest(scope="jobs"), fake_user(id="u", access_token="t"), fake_settings())

    final = db.updates[-1][2]
    assert (final["status"], final["error"]) == ("failed", "Scoring isn't available right now. The admin has been notified. Try again later.")
    [(subject, key)] = alerts
    assert subject == "No Anthropic key" and key == f"no-anthropic-key/{datetime.now(UTC).date().isoformat()}"


PDF = base64.b64encode(b"%PDF-1.7 a job description").decode()


def read_pdf_as(monkeypatch: pytest.MonkeyPatch, text: str, heading: JobHeading | None = None) -> list[str]:
    """Reads any PDF as `text` and has Claude return `heading`; returns the texts Claude was asked about."""
    asked: list[str] = []

    def read(client: Any, model: str, pdf_text: str) -> JobHeading:
        asked.append(pdf_text)
        return heading or JobHeading(title=None, company=None)

    monkeypatch.setattr(main, "extract_pdf_text", lambda data: text)
    monkeypatch.setattr(main, "read_job_heading", read)
    monkeypatch.setattr(main, "anthropic_key", lambda service, user_id, settings: "key")
    monkeypatch.setattr(main, "make_client", lambda key: None)
    return asked


def test_a_pdf_job_with_its_title_and_company_is_saved_without_a_link_or_a_claude_call(monkeypatch: pytest.MonkeyPatch):
    db = OutsideRest()
    asked = read_pdf_as(monkeypatch, "Senior Engineer at Acme. Builds payments.")

    add_outside(monkeypatch, db, pdf=PDF, title="Senior Engineer", company="Acme")

    [saved] = db.tables["postings"]
    assert (saved["source"], saved["title"], saved["company"], saved["url"], saved["description"]) == (
        "manual",
        "Senior Engineer",
        "Acme",
        None,
        "Senior Engineer at Acme. Builds payments.",
    )
    assert asked == []


def test_a_pdf_jobs_missing_title_and_company_are_read_from_it(monkeypatch: pytest.MonkeyPatch):
    db = OutsideRest()
    asked = read_pdf_as(monkeypatch, "Staff Engineer, Ramp. Builds payments.", JobHeading(title="Staff Engineer", company="Ramp"))

    add_outside(monkeypatch, db, pdf=PDF, company="Ramp, Inc.")

    [saved] = db.tables["postings"]
    assert (saved["title"], saved["company"]) == ("Staff Engineer", "Ramp, Inc.")
    assert asked == ["Staff Engineer, Ramp. Builds payments."]


def test_a_pdf_that_names_no_company_asks_for_it(monkeypatch: pytest.MonkeyPatch):
    read_pdf_as(monkeypatch, "Staff Engineer. Builds payments.", JobHeading(title="Staff Engineer", company=None))

    with pytest.raises(HTTPException) as refused:
        add_outside(monkeypatch, OutsideRest(), pdf=PDF)

    assert (refused.value.status_code, refused.value.detail) == (
        422,
        "Couldn't find the job's title and company in this PDF. Enter them to add it.",
    )


def test_a_scanned_pdf_or_a_file_that_isnt_a_pdf_is_refused(monkeypatch: pytest.MonkeyPatch):
    with pytest.raises(HTTPException) as unreadable:
        add_outside(monkeypatch, OutsideRest(), pdf=base64.b64encode(b"not a pdf").decode(), title="Engineer", company="Acme")
    read_pdf_as(monkeypatch, "")
    with pytest.raises(HTTPException) as scanned:
        add_outside(monkeypatch, OutsideRest(), pdf=PDF, title="Engineer", company="Acme")

    assert (unreadable.value.status_code, unreadable.value.detail) == (400, "This file isn't a readable PDF.")
    assert (scanned.value.status_code, scanned.value.detail) == (422, "No text found in this PDF. Scanned PDFs aren't supported.")


def test_an_outside_job_needs_a_link_or_a_pdf():
    with pytest.raises(ValidationError, match="link or a PDF"):
        main.OutsideJob(title="Engineer", company="Acme", description="Builds things.")


def test_an_outside_job_with_another_link_on_the_same_site_is_added_as_its_own_job(monkeypatch: pytest.MonkeyPatch):
    tracked = {
        "id": "posting-1",
        "source": "manual",
        "url": "https://careers.example.com/job/san-francisco/senior-ai-ml-engineer/1",
        "title": "Senior AI/ML Engineer",
        "company": "Example",
    }
    db = OutsideRest(postings=[tracked], applications=[{"id": "app-1", "posting_id": "posting-1", "status": "applied"}])

    result = add_outside(
        monkeypatch,
        db,
        url="https://careers.example.com/job/eden-prairie/sr-ai-ml-engineer/2",
        title="Sr. AI/ML Engineer",
        company="Example",
        description="Builds models.",
    )

    assert result == {"application_id": "applications-2"}
    [(_, application)] = [insert for insert in db.inserts if insert[0] == "applications"]
    assert application["posting_id"] == "postings-2"


def ramp_tracked_on_jobs(status: str = "applied") -> OutsideRest:
    hn = {
        "id": "hn-1",
        "source": "hackernews",
        "url": "https://news.ycombinator.com/item?id=1",
        "title": "Sr Software Engineer, Backend",
        "company": "Ramp",
    }
    board = {"id": "board-1", "source": "ashby", "url": RAMP_JOB, "title": "Senior Software Engineer Backend", "company": "Ramp"}
    return OutsideRest(
        postings=[hn, board],
        applications=[{"id": "app-1", "posting_id": "hn-1", "status": status, "in_tracker": False}],
        companies=[{"source": "ashby", "board": "ramp", "name": "Ramp"}],
    )


def test_an_outside_job_that_may_be_on_jobs_waits_for_the_user_to_confirm(monkeypatch: pytest.MonkeyPatch):
    db = ramp_tracked_on_jobs()

    with pytest.raises(main.CodedError) as refused:
        add_outside(monkeypatch, db, url=RAMP_JOB)

    assert (refused.value.status_code, refused.value.code, refused.value.fields) == (
        409,
        main.JOB_POSSIBLE_DUPLICATE,
        {"application_id": "app-1"},
    )
    assert not [insert for insert in db.inserts if insert[0] == "applications"]
    assert not [update for update in db.updates if update[0] == "applications"]


def test_an_outside_job_added_anyway_is_its_own_job(monkeypatch: pytest.MonkeyPatch):
    db = ramp_tracked_on_jobs()

    result = add_outside(monkeypatch, db, url=RAMP_JOB, add_anyway=True)

    assert result == {"application_id": "applications-2"}
    [(_, application)] = [insert for insert in db.inserts if insert[0] == "applications"]
    assert application["posting_id"] == "board-1"


def test_an_outside_job_whose_link_is_already_on_jobs_is_refused_even_when_added_anyway(monkeypatch: pytest.MonkeyPatch):
    db = OutsideRest(
        postings=[{"id": "posting-1", "url": RAMP_JOB, "title": "Software Engineer, Backend", "company": "Ramp"}],
        applications=[{"id": "app-1", "posting_id": "posting-1", "status": "interviewing"}],
        companies=[{"source": "ashby", "board": "ramp", "name": "Ramp"}],
    )

    with pytest.raises(main.CodedError) as refused:
        add_outside(monkeypatch, db, url=RAMP_JOB, add_anyway=True)

    assert (refused.value.code, refused.value.fields) == (main.JOB_ALREADY_ADDED, {"application_id": "app-1"})
    assert not [update for update in db.updates if update[0] == "applications"]


def test_a_link_keeps_the_query_that_names_its_job_off_known_boards():
    assert main.job_link("https://gc.com/careers?ashby_jid=86355f25&utm_source=linkedin&gclid=x#Job-Openings") == (
        "https://gc.com/careers?ashby_jid=86355f25"
    )
    assert main.job_link("https://gc.com/careers/?utm_source=linkedin#Job-Openings") == "https://gc.com/careers"
    assert main.job_link(f"{RAMP_JOB}?departmentId=x#apply") == RAMP_JOB


def gamechanger_added_by_hand() -> OutsideRest:
    ads = {"id": "posting-1", "source": "manual", "url": "https://gc.com/careers", "title": "Software Engineer, Ads", "company": "GameChanger"}
    return OutsideRest(postings=[ads], applications=[{"id": "app-1", "posting_id": "posting-1", "status": "applied"}])


def test_a_job_added_by_hand_at_the_same_link_may_be_another_job_on_that_page(monkeypatch: pytest.MonkeyPatch):
    db = gamechanger_added_by_hand()

    with pytest.raises(main.CodedError) as refused:
        add_outside(monkeypatch, db, url="https://gc.com/careers#Job-Openings")

    assert (refused.value.status_code, refused.value.code, refused.value.fields) == (
        409,
        main.JOB_POSSIBLE_DUPLICATE,
        {"application_id": "app-1"},
    )


def test_a_job_added_anyway_at_a_link_added_by_hand_is_saved_from_its_details(monkeypatch: pytest.MonkeyPatch):
    db = gamechanger_added_by_hand()

    with pytest.raises(main.CodedError) as refused:
        add_outside(monkeypatch, db, url="https://gc.com/careers", add_anyway=True)
    assert refused.value.code == main.JOB_LINK_UNREADABLE

    result = add_outside(
        monkeypatch,
        db,
        url="https://gc.com/careers",
        add_anyway=True,
        title="Senior Software Engineer, Platform",
        company="GameChanger",
        description="Builds the platform.",
    )

    assert result == {"application_id": "applications-2"}
    new = db.tables["postings"][-1]
    assert (new["id"], new["source"], new["url"], new["title"]) == (
        "postings-2",
        "manual",
        "https://gc.com/careers",
        "Senior Software Engineer, Platform",
    )


class PatternRest(JobRest):
    """Answers the pattern query with `jobs` and records the profile it saves."""

    def __init__(self, jobs: list[dict[str, Any]], profile: list[dict[str, Any]] | None = None):
        super().__init__(None)
        self.jobs = jobs
        self.profile = profile or []

    def select(self, table: str, params: dict[str, str]) -> list[dict[str, Any]]:
        if table == "profiles":
            return self.profile
        return self.jobs if table == "applications" else super().select(table, params)


def call_patterns(monkeypatch: pytest.MonkeyPatch, db: PatternRest, **fakes: Any) -> dict[str, Any]:
    monkeypatch.setattr(main, "user_db", lambda settings, token: db)
    monkeypatch.setattr(main, "service_db", lambda settings: db)
    monkeypatch.setattr(main, "decrypt", lambda ciphertext, key: "key")
    monkeypatch.setattr(main, "make_client", lambda key: None)
    for name, fake in fakes.items():
        monkeypatch.setattr(main, name, fake)
    settings = fake_settings(agent_encryption_key="k", analysis_model="claude-haiku-5-5")
    return main.post_rejection_patterns(fake_user(id="u", access_token="t"), settings)


def test_rejection_patterns_need_three_rejected_jobs_before_calling_claude(monkeypatch: pytest.MonkeyPatch):
    def find(*args: Any) -> dict[str, Any]:
        raise AssertionError("Claude was called")

    db = PatternRest([{"status": "rejected"}, {"status": "rejected"}, {"status": "interviewing"}])

    with pytest.raises(HTTPException) as refused:
        call_patterns(monkeypatch, db, find_patterns=find)

    assert refused.value.status_code == 400 and "3" in refused.value.detail


def test_rejection_patterns_start_from_the_saved_ones_and_are_saved_on_the_profile(monkeypatch: pytest.MonkeyPatch):
    patterns = {"patterns": [{"pattern": "AWS roles", "jobs": ["A at Acme"], "suggestion": "Add AWS."}]}
    db = PatternRest([{"status": "rejected"}] * 3 + [{"status": "offer"}], [{"rejection_patterns": patterns}])
    calls: list[tuple[int, int, list[Any]]] = []

    def find(client: Any, model: str, rejected: list[Any], progressed: list[Any], current: list[Any]) -> dict[str, Any]:
        calls.append((len(rejected), len(progressed), current))
        return patterns

    result = call_patterns(monkeypatch, db, find_patterns=find)

    assert calls == [(3, 1, patterns["patterns"])]
    assert result["rejection_patterns"] == patterns
    [(table, row)] = db.inserts
    assert table == "profiles" and row["user_id"] == "u"
    assert row["rejection_patterns"] == patterns and row["rejection_patterns_at"]



class CompanyRest(Rest):
    """A directory of `companies` that records updates."""

    def __init__(self, companies: list[dict[str, Any]], postings: list[dict[str, Any]] | None = None):
        self.companies = companies
        self.postings = postings or []
        self.updates: list[tuple[str, dict[str, str], dict[str, Any]]] = []

    def select_all(self, table: str, params: dict[str, str], page: int = 1000) -> list[dict[str, Any]]:
        return self.companies if table == "companies" else self.postings

    def update(self, table: str, filters: dict[str, str], patch: dict[str, Any]) -> list[dict[str, Any]]:
        self.updates.append((table, filters, patch))
        return [patch]


def rename(monkeypatch: pytest.MonkeyPatch, db: CompanyRest, name: str) -> dict[str, str]:
    monkeypatch.setattr(main, "service_db", lambda settings: db)
    return main.put_company_name("c-1", CompanyNameRequest(name=name), fake_user(id="u", admin=True), fake_settings())


ACME = {"id": "c-1", "source": "ashby", "board": "acme", "name": "acme"}


def test_renaming_a_company_saves_the_name_and_renames_its_postings(monkeypatch: pytest.MonkeyPatch):
    db = CompanyRest([ACME])

    assert rename(monkeypatch, db, "  Acme   Corp ") == {"name": "Acme Corp"}

    [(table, filters, patch), postings] = db.updates
    assert (table, filters, patch["name"]) == ("companies", {"id": "eq.c-1"}, "Acme Corp") and patch["name_edited_at"]
    assert postings == ("postings", {"source": "eq.ashby", "board": "eq.acme"}, {"company": "Acme Corp"})


def test_a_company_cant_take_a_name_another_company_has(monkeypatch: pytest.MonkeyPatch):
    db = CompanyRest([ACME, {"id": "c-2", "source": "lever", "board": "beta", "name": "Beta Labs"}])

    with pytest.raises(HTTPException) as refused:
        rename(monkeypatch, db, "beta  labs")

    assert refused.value.status_code == 409 and db.updates == []


def test_renaming_a_company_needs_an_admin():
    [route] = [route for route in main.app.routes if isinstance(route, APIRoute) and route.path == "/admin/companies/{company_id}/name"]

    assert admin_user in [dependency.call for dependency in route.dependant.dependencies]


def test_a_workday_link_missing_from_its_board_is_read_on_its_own(monkeypatch: pytest.MonkeyPatch):
    db = OutsideRest(companies=[{"source": "workday", "board": "acme.wd5/acmecareers", "name": "Acme"}])
    read = Posting(
        source="workday",
        board="acme.wd5/acmecareers",
        external_id="/job/US-TX-Austin/Engineer_7",
        title="Engineer 7",
        company="Acme",
        location="US, TX, Austin",
        url="https://acme.wd5.myworkdayjobs.com/acmecareers/job/US-TX-Austin/Engineer_7",
        description="Build and ship.",
        posted_at=None,
    )
    asked: list[tuple[str, str, str, str]] = []
    monkeypatch.setattr(main, "fetch_live", lambda source, board, company: [])
    monkeypatch.setattr(main, "job_from_link", lambda *args: asked.append(args) or read)

    add_outside(monkeypatch, db, url="https://acme.wd5.myworkdayjobs.com/en-US/AcmeCareers/details/Engineer_7")

    [saved] = db.tables["postings"]
    assert (saved["source"], saved["external_id"], saved["company"]) == ("workday", read.external_id, "Acme")
    assert asked == [("workday", "acme.wd5/acmecareers", "https://acme.wd5.myworkdayjobs.com/en-US/AcmeCareers/details/Engineer_7", "Acme")]


def test_renaming_a_company_renames_jobs_added_by_hand_under_its_old_name(monkeypatch: pytest.MonkeyPatch):
    db = CompanyRest([ACME], postings=[{"id": "p-1", "company": " ACME "}, {"id": "p-2", "company": "Acme Labs"}])

    rename(monkeypatch, db, "Acme Corp")

    assert db.updates[-1] == ("postings", {"id": "in.(p-1)"}, {"company": "Acme Corp"})


def answer_skill(monkeypatch: pytest.MonkeyPatch, body: SkillAnswer, db: JobRest) -> tuple[dict[str, Any], list[tuple[str, str | None]]]:
    """Posts `body` to the skills endpoint; returns its answer and the skill and note each resume line was written from."""
    written: list[tuple[str, str | None]] = []

    def line(client: Any, model: str, resume: str, skill: str, detail: str | None) -> str:
        written.append((skill, detail))
        return f"Used {skill}."

    monkeypatch.setattr(main, "user_db", lambda settings, token: db)
    monkeypatch.setattr(main, "service_db", lambda settings: db)
    monkeypatch.setattr(main, "decrypt", lambda ciphertext, key: "key")
    monkeypatch.setattr(main, "make_client", lambda key: None)
    monkeypatch.setattr(main, "resume_line", line)
    monkeypatch.setattr(db, "insert", lambda table, row, on_conflict=None, select=None: db.inserts.append((table, row)) or [row])
    settings = fake_settings(agent_encryption_key="k", analysis_model="claude-haiku-5-5")
    return main.post_skill(body, fake_user(id="u", access_token="t"), settings), written


def test_a_skill_the_user_has_is_saved_with_a_resume_line_from_their_note(monkeypatch: pytest.MonkeyPatch):
    db = JobRest(None)

    saved, written = answer_skill(monkeypatch, SkillAnswer(name=" Kubernetes ", has=True, detail=" ran staging on EKS "), db)

    assert written == [("Kubernetes", "ran staging on EKS")]
    assert saved == {"user_id": "u", "name": "Kubernetes", "has": True, "detail": "ran staging on EKS", "line": "Used Kubernetes."}
    assert [table for table, _ in db.inserts] == ["skills"]


def test_a_skill_the_user_does_not_have_is_saved_without_a_resume_line(monkeypatch: pytest.MonkeyPatch):
    saved, written = answer_skill(monkeypatch, SkillAnswer(name="Go", has=False), JobRest(None))

    assert written == [] and saved["has"] is False and saved["line"] is None
