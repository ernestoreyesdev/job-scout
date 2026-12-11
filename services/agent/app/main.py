import base64
import binascii
import io
import logging
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Annotated, Any
from urllib.parse import parse_qsl, urlencode, urlparse

from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.agents.discovery.agent import name_companies
from app.agents.gap_analysis.agent import GapAnalysisError, analyze_gaps, resume_line
from app.agents.job_pdf.agent import JobPdfError, read_job_heading
from app.agents.lessons.agent import MIN_JOBS, LessonsError, relearn, signal_jobs
from app.agents.orchestrator import (
    EDITED_FIELDS,
    Board,
    ImportResult,
    SearchResult,
    add_companies_by_name,
    import_companies,
    job_key,
    label_if_new,
    normalized,
    record_board_checks,
    remove_duplicate_names,
    rescore as orchestrate_rescore,
    run_search as orchestrate_search,
    with_edits,
)
from app.agents.rejections.agent import RejectionError, find_patterns, pattern_jobs
from app.agents.rejections.prompts import MIN_PATTERN_JOBS
from app.agents.schemas import (
    MAX_DESCRIPTION_LENGTH,
    AnthropicKeyRequest,
    CompanyImport,
    CompanyNameRequest,
    OutsideJob,
    RescoreRequest,
    RunError,
    SearchRule,
    SkillAnswer,
)
from app.auth import CurrentUser, admin_user, current_user
from app.config import Settings, get_settings
from app.crypto import decrypt, encrypt, key_hint
from app.db import Conflict, Rest, service_db, user_db
from app.mail import alert_admin
from app.runs import UNFINISHED, record_run
from app.sources import board_from_url, default_name, fetch_live, job_at_link, job_from_link
from app.sources.base import BoardNotFound, CompanyBoard, CompanyNotFound, Posting
from app.telemetry import CallLog, RecordingClient, configure_logging, configure_sentry, recorded_claude

logger = logging.getLogger("agent")
configure_logging()
configure_sentry()

RUN_TIME_LIMIT = timedelta(minutes=10)
NO_KEY = "Scoring isn't available right now. The admin has been notified. Try again later."
# Error codes the web app acts on, sent beside the message.
JOB_LINK_UNREADABLE = "job_link_unreadable"
JOB_ALREADY_ADDED = "job_already_added"
JOB_POSSIBLE_DUPLICATE = "job_possible_duplicate"
# Link query parameters that only say where a click came from, besides any starting with utm_.
TRACKING_PARAMETERS = {"gclid", "fbclid"}


app = FastAPI(title="job-finder agent")

User = Annotated[CurrentUser, Depends(current_user)]
Admin = Annotated[CurrentUser, Depends(admin_user)]
Config = Annotated[Settings, Depends(get_settings)]


@lru_cache(maxsize=16)
def make_client(api_key: str) -> Any:
    """One Anthropic client per key, reused across requests and runs."""
    import anthropic

    return anthropic.Anthropic(api_key=api_key)


def extract_docx_text(data: bytes) -> str:
    """Paragraphs, then table cells, in document order within each."""
    from docx import Document

    document = Document(io.BytesIO(data))
    lines = [p.text for p in document.paragraphs]
    for table in document.tables:
        for row in table.rows:
            lines.append(" | ".join(cell.text for cell in row.cells))
    return "\n".join(line.strip() for line in lines if line.strip())


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.put("/me/anthropic-key")
def put_anthropic_key(body: AnthropicKeyRequest, user: User, settings: Config) -> dict[str, str]:
    validate_anthropic_key(body.api_key, settings)
    hint = key_hint(body.api_key)
    service_db(settings).insert(
        "api_credentials",
        {"user_id": user.id, "provider": "anthropic", "ciphertext": encrypt(body.api_key, settings.agent_encryption_key)},
        on_conflict="user_id,provider",
    )
    user_db(settings, user.access_token).insert(
        "profiles", {"user_id": user.id, "anthropic_key_hint": hint}, on_conflict="user_id"
    )
    return {"hint": hint}


@app.delete("/me/anthropic-key", status_code=204)
def delete_anthropic_key(user: User, settings: Config) -> None:
    service_db(settings).delete("api_credentials", {"user_id": f"eq.{user.id}", "provider": "eq.anthropic"})
    user_db(settings, user.access_token).insert(
        "profiles", {"user_id": user.id, "anthropic_key_hint": None}, on_conflict="user_id"
    )


@app.post("/resumes/{resume_id}/extract")
def extract_resume(resume_id: str, user: User, settings: Config) -> dict[str, Any]:
    db = user_db(settings, user.access_token)
    rows = db.select("resumes", {"id": f"eq.{resume_id}", "select": "id,storage_path,file_name"})
    if not rows:
        raise HTTPException(404, "Resume not found.")
    resume = rows[0]
    file_name = resume["file_name"].lower()
    if file_name.endswith(".docx"):
        extract = extract_docx_text
    elif file_name.endswith(".pdf"):
        extract = extract_pdf_text
    else:
        raise HTTPException(400, "Only PDF and .docx resumes are supported.")

    text = extract(db.download("resumes", resume["storage_path"]))
    if not text:
        raise HTTPException(422, "No text found in this file. Scanned PDFs aren't supported.")
    db.update("resumes", {"id": f"eq.{resume_id}"}, {"text": text})
    return {"id": resume_id, "characters": len(text)}


@app.post("/runs/search", status_code=202)
def start_search(body: SearchRule, user: User, settings: Config, background: BackgroundTasks) -> dict[str, str]:
    return queue_run("search", body, user, settings, background, run_search)


def run_search(run_id: str, body: SearchRule, user: CurrentUser, settings: Settings) -> None:
    def work(client: Any, db: Rest, service: Rest, report: Callable[[str], None], timings: dict[str, int]) -> dict[str, Any]:
        resume = None
        if body.score:
            resumes = db.select("resumes", {"is_primary": "eq.true", "select": "id,text"})
            if not resumes or not resumes[0]["text"]:
                raise RunError("Upload a resume first, or search without scoring.")
            resume = resumes[0]
        try:
            result = orchestrate_search(
                rule=body,
                client=client,
                settings=settings,
                resume_id=resume["id"] if resume else None,
                resume_text=resume["text"] if resume else None,
                user_id=user.id,
                user=db,
                service=service,
                report=report,
                timings=timings,
            )
        except CompanyNotFound as exc:
            return {"status": "failed", "error": str(exc), "error_code": "company_not_found", "progress": None}
        return {
            "status": "done",
            "error": None,
            "error_code": None,
            "progress": summarize(result),
            "jobs_added": result.kept,
            "unreachable_boards": result.unreachable_boards,
            "board_fetches": result.board_fetches,
        }

    execute_run(run_id, "search", user, settings, work)


def extract_pdf_text(data: bytes) -> str:
    """Text of every page in order; empty for scanned PDFs with no text layer."""
    from pypdf import PdfReader

    pages = (page.extract_text() or "" for page in PdfReader(io.BytesIO(data)).pages)
    lines = "\n".join(pages).splitlines()
    return "\n".join(line.strip() for line in lines if line.strip())


def summarize(result: SearchResult) -> str:
    """Final one-line progress for a finished search."""
    if result.company and result.found == 0:
        return f"Found {result.company}, but it has no open jobs listed."
    if result.matched == 0:
        return "No jobs match your search."
    if result.kept == 0:
        if result.scored and result.min_score:
            return f"No new jobs scored {result.min_score} or higher."
        if result.failed:
            return "Couldn't score the matching jobs. Try again."
        return "No new jobs: every match is already on your list."
    jobs = "job" if result.kept == 1 else "jobs"
    if result.scored == 0:
        return f"Added the {result.kept} newest {jobs}."
    if result.min_score:
        return f"Added {result.kept} {jobs} scoring {result.min_score} or higher."
    if result.kept < result.scored:
        return f"Added your {result.kept} best-matching {jobs}."
    return f"Added {result.kept} {jobs}."


def fail_runs(db: Rest, filters: dict[str, str], error: str) -> None:
    """Marks matching unfinished runs as failed with error code timed_out, so they stop showing as running."""
    db.update(
        "agent_runs",
        filters,
        {
            "status": "failed",
            "error": error,
            "error_code": "timed_out",
            "progress": None,
            "finished_at": datetime.now(UTC).isoformat(),
        },
    )


@app.post("/runs/rescore", status_code=202)
def start_rescore(body: RescoreRequest, user: User, settings: Config, background: BackgroundTasks) -> dict[str, str]:
    return queue_run("rescore", body, user, settings, background, run_rescore)


def run_rescore(run_id: str, body: RescoreRequest, user: CurrentUser, settings: Settings) -> None:
    def work(client: Any, db: Rest, service: Rest, report: Callable[[str], None], timings: dict[str, int]) -> dict[str, Any]:
        resumes = db.select("resumes", {"is_primary": "eq.true", "select": "id,text"})
        if not resumes or not resumes[0]["text"]:
            raise RunError("Upload a resume first.")
        scored = orchestrate_rescore(
            client=client,
            settings=settings,
            resume_id=resumes[0]["id"],
            resume_text=resumes[0]["text"],
            user_id=user.id,
            user=db,
            service=service,
            report=report,
            scope=body.scope,
            application_id=body.application_id,
            timings=timings,
        )
        if len(scored) == 1:
            progress = f"Scored {scored[0].title} at {scored[0].company} against your current resume."
        elif scored:
            progress = f"Scored {len(scored)} jobs with your current resume."
        else:
            progress = "Every job is already scored with your current resume."
        return {"status": "done", "error": None, "error_code": None, "progress": progress}

    execute_run(run_id, "rescore", user, settings, work)


@app.post("/runs/import", status_code=202)
def start_import(body: CompanyImport, user: User, settings: Config, background: BackgroundTasks) -> dict[str, str]:
    return queue_run("import", body, user, settings, background, run_import)


def run_import(run_id: str, body: CompanyImport, user: CurrentUser, settings: Settings) -> None:
    def work(client: Any, db: Rest, service: Rest, report: Callable[[str], None], timings: dict[str, int]) -> dict[str, Any]:
        result = import_companies(entries=body.entries, client=client, settings=settings, service=service, report=report)
        return {"status": "done", "error": None, "error_code": None, "progress": summarize_import(result)}

    execute_run(run_id, "import", user, settings, work)


def summarize_import(result: ImportResult) -> str:
    """Final one-line progress for a finished import."""
    parts = [f"Added {len(result.added)} {'company' if len(result.added) == 1 else 'companies'}"]
    if result.empty:
        parts.append(f"{', '.join(result.empty)} {'has' if len(result.empty) == 1 else 'have'} no open jobs listed")
    if result.existing:
        parts.append(f"{result.existing} already in the directory")
    if result.not_found:
        parts.append(f"couldn't find {', '.join(result.not_found)}")
    return ", ".join(parts) + "."


def claude_and_resume(user: CurrentUser, settings: Settings) -> tuple[Any, str, CallLog]:
    """
    The user's recording Claude client, primary resume text and the log its
    calls go to, or a 400 saying which one is missing.
    """
    api_key = anthropic_key(service_db(settings), user.id, settings)
    if not api_key:
        raise HTTPException(400, missing_key(settings))
    resumes = user_db(settings, user.access_token).select("resumes", {"is_primary": "eq.true", "select": "text"})
    if not resumes or not resumes[0]["text"]:
        raise HTTPException(400, "Upload a resume first.")
    calls = CallLog()
    return RecordingClient(make_client(api_key), calls), resumes[0]["text"], calls


@app.post("/applications/{application_id}/gap-analysis")
def post_gap_analysis(application_id: str, user: User, settings: Config) -> dict[str, Any]:
    import anthropic

    db = user_db(settings, user.access_token)
    rows = db.select(
        "applications",
        {"id": f"eq.{application_id}", "select": f"id,{EDITED_FIELDS},posting:postings({','.join(Posting.model_fields)})"},
    )
    if not rows:
        raise HTTPException(404, "Job not found.")
    skills = [row["name"] for row in db.select("skills", {"select": "name", "order": "name"})]
    client, resume_text, calls = claude_and_resume(user, settings)
    try:
        analysis = analyze_gaps(client, settings.analysis_model, resume_text, with_edits(rows[0]), skills)
    except (GapAnalysisError, anthropic.APIError) as error:
        raise HTTPException(502, f"Couldn't analyze this job: {error}")
    finally:
        usage = calls.usage()
        calls.save(service_db(settings))
    db.update(
        "applications",
        {"id": f"eq.{application_id}"},
        {"gap_analysis": analysis.model_dump(), "gap_analyzed_at": datetime.now(UTC).isoformat()},
    )
    return {"gap_analysis": analysis.model_dump(), "usage": usage.model_dump()}


def anthropic_key(service: Rest, user_id: str, settings: Settings) -> str | None:
    """
    The user's saved Anthropic key, else the shared key an admin saved, else
    the ANTHROPIC_API_KEY setting, else None.
    """
    credentials = service.select(
        "api_credentials", {"user_id": f"eq.{user_id}", "provider": "eq.anthropic", "select": "ciphertext"}
    )
    if not credentials:
        credentials = service.select("shared_credentials", {"provider": "eq.anthropic", "select": "ciphertext"})
    if credentials:
        return decrypt(credentials[0]["ciphertext"], settings.agent_encryption_key)
    return settings.anthropic_api_key


@app.post("/runs/{run_id}/stop")
def stop_run(run_id: str, user: User, settings: Config) -> dict[str, str]:
    """Stops a queued or running run; its background task halts at its next progress update."""
    db = user_db(settings, user.access_token)
    stopped = db.update(
        "agent_runs",
        {"id": f"eq.{run_id}", "status": UNFINISHED, "select": "id"},
        {"status": "stopped", "progress": "Stopped.", "finished_at": datetime.now(UTC).isoformat()},
    )
    if not stopped:
        raise HTTPException(409, "This search already finished.")
    return {"status": "stopped"}


def validate_anthropic_key(api_key: str, settings: Settings) -> None:
    """Raises a 400 or 502 unless Anthropic accepts the key for the scoring model."""
    import anthropic

    try:
        make_client(api_key).models.retrieve(settings.scoring_model)
    except anthropic.AuthenticationError:
        raise HTTPException(400, "Anthropic rejected this key.")
    except anthropic.PermissionDeniedError:
        raise HTTPException(400, f"This key can't use {settings.scoring_model}.")
    except anthropic.APIConnectionError:
        raise HTTPException(502, "Couldn't reach Anthropic to validate the key.")


@app.put("/admin/anthropic-key")
def put_shared_key(body: AnthropicKeyRequest, admin: Admin, settings: Config) -> dict[str, str]:
    """Validates and saves the shared key runs use when a user has no key of their own."""
    validate_anthropic_key(body.api_key, settings)
    hint = key_hint(body.api_key)
    service_db(settings).insert(
        "shared_credentials",
        {"provider": "anthropic", "ciphertext": encrypt(body.api_key, settings.agent_encryption_key), "hint": hint},
        on_conflict="provider",
    )
    return {"hint": hint}


@app.delete("/admin/anthropic-key", status_code=204)
def delete_shared_key(admin: Admin, settings: Config) -> None:
    service_db(settings).delete("shared_credentials", {"provider": "eq.anthropic"})


@app.post("/applications/outside", status_code=201)
def add_outside_job(body: OutsideJob, user: User, settings: Config, background: BackgroundTasks) -> dict[str, str]:
    """
    Adds a job the user applied to outside the app to their Jobs, dated the day
    they applied. Moves it to `body.status` when it's past applied, and a job
    still on the Tracker, from this source or another, moves instead of being
    added twice. A 409 with the job's `application_id` when it's already on
    Jobs, or may be by company and title unless `body.add_anyway`. A job the user
    added by hand at the same link only may be, since one careers page can list
    several jobs; adding anyway saves a new job from the details given. A PDF gives the job's description, and its title and
    company when they're missing. When the job has no link on a known board,
    its company is looked up by name afterwards.
    """
    db, service = user_db(settings, user.access_token), service_db(settings)
    link = job_link(body.url) if body.url else None
    by_hand = (
        db.select(
            "applications",
            {
                "select": "id,status,posting:postings!inner(id)",
                "posting.url": f"eq.{link}",
                "posting.source": "eq.manual",
                "status": "neq.new",
                "limit": "1",
            },
        )
        if link
        else []
    )
    if by_hand and not body.add_anyway:
        raise CodedError(
            409,
            "This job may be a duplicate from the one below. Confirm first before adding.",
            JOB_POSSIBLE_DUPLICATE,
            application_id=by_hand[0]["id"],
        )
    if body.pdf:
        body = with_pdf_details(body, user, settings, service)
    posting_id, added = outside_posting(service, body, link, new_by_hand=bool(by_hand))
    if added:
        label_linked_board(added, user, settings, service)
    if body.company and (body.url is None or board_from_url(body.url) is None):
        background.add_task(add_linked_company, body.company, user, settings)
    exact = db.select("applications", {"posting_id": f"eq.{posting_id}", "select": "id,status"})
    rows = exact or ([] if body.add_anyway else same_job(db, service, posting_id))
    if exact and exact[0]["status"] != "new":
        raise CodedError(409, "This job is already in Jobs.", JOB_ALREADY_ADDED, application_id=exact[0]["id"])
    if rows and rows[0]["status"] != "new":
        raise CodedError(
            409,
            "This job may be a duplicate from the one below. Confirm first before adding.",
            JOB_POSSIBLE_DUPLICATE,
            application_id=rows[0]["id"],
        )
    if not rows:
        rows = db.insert(
            "applications",
            {"user_id": user.id, "posting_id": posting_id, "status": "applied", "in_tracker": False, "added_by": "user"},
            select="id,status",
        )
    else:
        db.update("applications", {"id": f"eq.{rows[0]['id']}"}, {"status": "applied"})
    application_id = rows[0]["id"]
    if body.applied_on:
        applied = db.select(
            "application_events",
            {"application_id": f"eq.{application_id}", "status": "eq.applied", "select": "id", "order": "changed_at.desc", "limit": "1"},
        )
        if applied:
            db.update("application_events", {"id": f"eq.{applied[0]['id']}"}, {"changed_at": body.applied_on.isoformat()})
    if body.status != "applied":
        db.update("applications", {"id": f"eq.{application_id}"}, {"status": body.status})
    return {"application_id": application_id}


def outside_posting(service: Rest, body: OutsideJob, link: str | None, new_by_hand: bool) -> tuple[str, CompanyBoard | None]:
    """
    The id of the saved job at `link`: one already saved, else the job read
    from its board and saved, else a manual job from the title, company and description given,
    with no link when `link` is None. With `new_by_hand`, jobs saved by hand at the link are passed over.
    A known board the link is on joins the directory with all its open jobs when it isn't there yet;
    that board comes back second.
    """
    filters = {"url": f"eq.{link}", "select": "id", "limit": "1", **({"source": "neq.manual"} if new_by_hand else {})}
    saved = service.select("postings", filters) if link else []
    board = board_from_url(link) if link else None
    added: CompanyBoard | None = None
    listed: list[Posting] = []
    company = ""
    if board:
        source, slug = board
        names = service.select("companies", {"source": f"eq.{source}", "board": f"eq.{slug}", "select": "name"})
        company = names[0]["name"] if names else default_name(source, slug)
        if not saved or not names:
            try:
                listed = fetch_live(source, slug, company)
            except BoardNotFound:
                board = None
        if board and not names:
            name = listed[0].company if listed else default_name(source, slug)
            record_board_checks(service, [Board(source, slug, name, "link")], {(source, slug): listed}, [])
            remove_duplicate_names(service)
            added = CompanyBoard(source=source, board=slug, name=name, postings=listed)
    if saved:
        return saved[0]["id"], added
    match = job_at_link(board[0], listed, link) if board and link else None
    if board and link and not match:
        match = job_from_link(board[0], board[1], link, company)
    if match:
        [row] = service.insert("postings", match.row(), on_conflict="source,external_id", select="id")
        return row["id"], added
    if not (body.title and body.company and body.description):
        raise CodedError(
            422, "Couldn't find this job from its link. Enter its title, company and description to add it.", JOB_LINK_UNREADABLE
        )
    manual = Posting(
        source="manual",
        board="manual",
        external_id=uuid.uuid4().hex,
        title=body.title,
        company=body.company,
        location=None,
        url=link,
        description=body.description or "",
        posted_at=None,
    )
    [row] = service.insert("postings", manual.row(), select="id")
    return row["id"], added


@app.delete("/me", status_code=204)
def delete_account(user: User, settings: Config) -> None:
    """
    Deletes the signed-in account: its resume files, then the account with
    everything personal, keeping its runs and scores without the user.
    Admin accounts are refused.
    """
    if user.admin:
        raise HTTPException(403, "Admin accounts can't be deleted.")
    service = service_db(settings)
    service.delete_folder("resumes", user.id)
    service.rpc("delete_account", {"target": user.id})


def same_job(user: Rest, service: Rest, posting_id: str) -> list[dict[str, Any]]:
    """
    The user's tracked job with the posting's company and title from any source, as [{id, status}], or [].
    A job with a different link on the same site is another job.
    """
    [posting] = service.select("postings", {"id": f"eq.{posting_id}", "select": "company,title,url"})
    key = job_key(posting["company"], posting["title"])
    rows = user.select("applications", {"select": "id,status,posting:postings(company,title,url)"})
    return [
        {"id": row["id"], "status": row["status"]}
        for row in rows
        if job_key(row["posting"]["company"], row["posting"]["title"]) == key
        and not other_job_on_same_site(posting["url"], row["posting"]["url"])
    ][:1]


def queue_run(
    kind: str,
    body: BaseModel,
    user: CurrentUser,
    settings: Settings,
    background: BackgroundTasks,
    task: Callable[..., None],
) -> dict[str, str]:
    """
    Fails the user's runs stuck past RUN_TIME_LIMIT, then queues a run of `kind`
    and starts `task` on it in the background; a 409 while another run is going.
    """
    db = user_db(settings, user.access_token)
    cutoff = (datetime.now(UTC) - RUN_TIME_LIMIT).isoformat()
    fail_runs(db, {"status": UNFINISHED, "created_at": f"lt.{cutoff}"}, f"Stopped after running for more than {RUN_TIME_LIMIT.total_seconds() // 60:.0f} minutes.")
    try:
        [run] = db.insert("agent_runs", {"user_id": user.id, "kind": kind, "input": body.model_dump()}, select="id")
    except Conflict as error:
        if error.run_already_going:
            raise HTTPException(409, "A search is already running. Wait for it to finish.") from None
        raise
    background.add_task(task, run["id"], body, user, settings)
    return {"run_id": run["id"]}


def execute_run(
    run_id: str,
    kind: str,
    user: CurrentUser,
    settings: Settings,
    work: Callable[[Any, Rest, Rest, Callable[[str], None], dict[str, int]], dict[str, Any]],
) -> None:
    """Records `work` as the run, with a Claude client on the user's Anthropic key; a missing key fails the run."""
    db = user_db(settings, user.access_token)
    service = service_db(settings)

    def connect() -> Any:
        api_key = anthropic_key(service, user.id, settings)
        if not api_key:
            raise RunError(missing_key(settings))
        return make_client(api_key)

    record_run(run_id, kind, db, service, connect, work)


@app.post("/me/lessons/refresh")
def post_lessons_refresh(user: User, settings: Config) -> dict[str, Any]:
    import anthropic

    service = service_db(settings)
    api_key = anthropic_key(service, user.id, settings)
    if not api_key:
        raise HTTPException(400, missing_key(settings))
    db = user_db(settings, user.access_token)
    jobs = signal_jobs(db)
    if len(jobs) < MIN_JOBS:
        raise HTTPException(400, f"Rate or apply to at least {MIN_JOBS} jobs first.")
    calls = CallLog()
    try:
        relearn(RecordingClient(make_client(api_key), calls), settings.analysis_model, db, user.id, jobs, datetime.now(UTC))
    except (LessonsError, anthropic.APIError) as error:
        raise HTTPException(502, f"Couldn't update what Job Scout has learned: {error}")
    finally:
        usage = calls.usage()
        calls.save(service)
    return {"usage": usage.model_dump()}


def missing_key(settings: Settings) -> str:
    """Emails the admin, at most once a day, that no Anthropic key is set, and returns the message users see."""
    alert_admin(
        settings,
        "No Anthropic key",
        ["A user tried to use Job Scout, but no Anthropic key is set.", "Save a shared key on the Admin page."],
        f"no-anthropic-key/{datetime.now(UTC).date().isoformat()}",
    )
    return NO_KEY


def label_linked_board(found: CompanyBoard, user: CurrentUser, settings: Settings, service: Rest) -> None:
    """Labels the company of a board a job link added, so staffing agencies stay out of searches; skipped without a key."""
    api_key = anthropic_key(service, user.id, settings)
    if not api_key:
        return
    try:
        with recorded_claude(service, make_client(api_key)) as (client, _):
            label_if_new(found, client, settings, service, name_companies)
    except Exception as error:
        logger.warning("labeling a linked board failed: %s", error)


def add_linked_company(company: str, user: CurrentUser, settings: Settings) -> None:
    """Adds the board of a manually added job's company, looked up by name; skipped without a key."""
    service = service_db(settings)
    api_key = anthropic_key(service, user.id, settings)
    if not api_key:
        return
    try:
        with recorded_claude(service, make_client(api_key)) as (client, _):
            add_companies_by_name(service, client, settings, [company], "link")
    except Exception as error:
        logger.warning("looking up a manually added company failed: %s", error)


class CodedError(HTTPException):
    """An HTTP error with a short code the web app can act on."""

    def __init__(self, status_code: int, detail: str, code: str, **fields: str):
        super().__init__(status_code, detail)
        self.code = code
        self.fields = fields


@app.exception_handler(CodedError)
async def coded_error(request: Request, error: CodedError) -> JSONResponse:
    """Sends a coded error's message as `detail`, its code as `code` and its other fields beside them."""
    return JSONResponse({"detail": error.detail, "code": error.code, **error.fields}, status_code=error.status_code)


def with_pdf_details(body: OutsideJob, user: CurrentUser, settings: Settings, service: Rest) -> OutsideJob:
    """
    `body` with its PDF's text as the description and a missing title or
    company read from it by Claude; a 400 for a file that isn't a readable PDF
    and a 422 when the PDF has no text or names neither.
    """
    import anthropic
    from pypdf.errors import PyPdfError

    try:
        text = extract_pdf_text(base64.b64decode(body.pdf or "", validate=True))
    except (binascii.Error, PyPdfError):
        raise HTTPException(400, "This file isn't a readable PDF.") from None
    if not text:
        raise HTTPException(422, "No text found in this PDF. Scanned PDFs aren't supported.")
    title, company = body.title, body.company
    if not (title and company):
        api_key = anthropic_key(service, user.id, settings)
        if not api_key:
            raise HTTPException(400, missing_key(settings))
        calls = CallLog()
        try:
            heading = read_job_heading(RecordingClient(make_client(api_key), calls), settings.analysis_model, text)
        except (JobPdfError, anthropic.APIError) as error:
            raise HTTPException(502, f"Couldn't read this PDF: {error}") from None
        finally:
            calls.save(service)
        title, company = title or heading.title, company or heading.company
    if not (title and company):
        raise HTTPException(422, "Couldn't find the job's title and company in this PDF. Enter them to add it.")
    return body.model_copy(update={"title": title, "company": company, "description": text[:MAX_DESCRIPTION_LENGTH]})


def other_job_on_same_site(link: str | None, other: str | None) -> bool:
    """Whether two links differ but are on the same site, so they point at two jobs."""
    return bool(link and other and link != other and urlparse(link).netloc == urlparse(other).netloc)


def job_link(url: str) -> str:
    """
    A job page link as it's saved: without its fragment, and on a known board without its query. Elsewhere the query
    can name the job, so only tracking parameters are dropped.
    """
    page = url.split("#")[0]
    bare = page.split("?")[0].rstrip("/")
    if board_from_url(bare):
        return bare
    kept = [(key, value) for key, value in parse_qsl(urlparse(page).query, keep_blank_values=True) if not tracking(key)]
    return f"{bare}?{urlencode(kept)}" if kept else bare


def tracking(parameter: str) -> bool:
    return parameter.lower().startswith("utm_") or parameter.lower() in TRACKING_PARAMETERS


@app.post("/me/rejections/patterns")
def post_rejection_patterns(user: User, settings: Config) -> dict[str, Any]:
    import anthropic

    db = user_db(settings, user.access_token)
    rejected, progressed = pattern_jobs(db)
    if len(rejected) < MIN_PATTERN_JOBS:
        raise HTTPException(400, f"Mark at least {MIN_PATTERN_JOBS} jobs rejected first.")
    service = service_db(settings)
    api_key = anthropic_key(service, user.id, settings)
    if not api_key:
        raise HTTPException(400, missing_key(settings))
    profile = db.select("profiles", {"select": "rejection_patterns"})
    current = ((profile[0]["rejection_patterns"] if profile else None) or {}).get("patterns", [])
    calls = CallLog()
    try:
        patterns = find_patterns(
            RecordingClient(make_client(api_key), calls), settings.analysis_model, rejected, progressed, current
        )
    except (RejectionError, anthropic.APIError) as error:
        raise HTTPException(502, f"Couldn't look for rejection patterns: {error}")
    finally:
        usage = calls.usage()
        calls.save(service)
    db.insert(
        "profiles",
        {"user_id": user.id, "rejection_patterns": patterns, "rejection_patterns_at": datetime.now(UTC).isoformat()},
        on_conflict="user_id",
    )
    return {"rejection_patterns": patterns, "usage": usage.model_dump()}


@app.put("/admin/companies/{company_id}/name")
def put_company_name(company_id: str, body: CompanyNameRequest, admin: Admin, settings: Config) -> dict[str, str]:
    """
    Renames a directory company and its postings, with the jobs added by hand under its old name; refreshes keep the
    name. A name another company has is refused.
    """
    name = " ".join(body.name.split())
    if not name:
        raise HTTPException(400, "Enter a name.")
    service = service_db(settings)
    companies = service.select_all("companies", {"select": "id,source,board,name"})
    company = next((row for row in companies if row["id"] == company_id), None)
    if not company:
        raise HTTPException(404, "Company not found.")
    if any(row["id"] != company_id and normalized(row["name"]) == normalized(name) for row in companies):
        raise HTTPException(409, f"{name} is already in the directory.")
    service.update("companies", {"id": f"eq.{company_id}"}, {"name": name, "name_edited_at": datetime.now(UTC).isoformat()})
    service.update("postings", {"source": f"eq.{company['source']}", "board": f"eq.{company['board']}"}, {"company": name})
    by_hand = service.select_all("postings", {"source": "eq.manual", "select": "id,company"})
    ids = [row["id"] for row in by_hand if normalized(row["company"]) == normalized(company["name"])]
    if ids:
        service.update("postings", {"id": f"in.({','.join(ids)})"}, {"company": name})
    return {"name": name}


@app.post("/skills")
def post_skill(body: SkillAnswer, user: User, settings: Config) -> dict[str, Any]:
    """Saves whether the user has a skill a job asks for; one they have gets a resume line written from their note."""
    import anthropic

    name = body.name.strip()
    if not name:
        raise HTTPException(422, "Name the skill.")
    detail = (body.detail or "").strip() or None
    line = None
    if body.has:
        client, resume_text, calls = claude_and_resume(user, settings)
        try:
            line = resume_line(client, settings.analysis_model, resume_text, name, detail)
        except (GapAnalysisError, anthropic.APIError) as error:
            raise HTTPException(502, f"Couldn't write the resume line: {error}")
        finally:
            calls.save(service_db(settings))
    row = {"user_id": user.id, "name": name, "has": body.has, "detail": detail, "line": line}
    [saved] = user_db(settings, user.access_token).insert("skills", row, on_conflict="user_id,name", select="id,name,has,detail,line")
    return saved
