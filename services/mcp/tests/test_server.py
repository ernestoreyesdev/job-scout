import base64
import json
import time
from typing import Any

import httpx
import pytest
import respx
from mcp.server.mcpserver.exceptions import ToolError

from job_scout_mcp import session
from job_scout_mcp.client import JobScout
from job_scout_mcp.server import build_server
from tests.fakes import AGENT, SUPABASE, fake_config, signed_in

REST = f"{SUPABASE}/rest/v1"
POSTING = {"title": "Sr. AI/ML Engineer", "company": "UnitedHealth Group", "description": "Build models.", "description_hash": "x"}

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
def server(tmp_path):
    config = fake_config(tmp_path)
    signed_in(config)
    return build_server(JobScout(config, httpx.Client()))


async def call(server, name: str, arguments: dict[str, Any] | None = None) -> Any:
    result = await server.call_tool(name, arguments or {})
    content = result.structured_content or {}
    return content["result"] if set(content) == {"result"} else content


@respx.mock
async def test_list_jobs_reads_jobs_past_new_as_the_user_with_their_edits(server):
    route = respx.get(f"{REST}/applications").mock(
        return_value=httpx.Response(200, json=[{"id": "a1", "edited_title": "AI Engineer", "edited_company": None, "posting": POSTING}])
    )

    [job] = await call(server, "list_jobs", {"company": "united", "hide_closed": True, "min_salary": 150000})

    request = route.calls[0].request
    assert request.headers["authorization"] == "Bearer access"
    assert request.url.params["status"] == "neq.new"
    assert request.url.params["posting.company"] == "ilike.*united*"
    assert request.url.params["posting.closed_at"] == "is.null"
    assert "salary_max.gte.150000" in request.url.params["posting.or"]
    assert job["posting"]["title"] == "AI Engineer"
    assert job["posting"]["company"] == "UnitedHealth Group"


@respx.mock
async def test_list_jobs_reads_the_tracker_and_one_status(server):
    route = respx.get(f"{REST}/applications").mock(return_value=httpx.Response(200, json=[]))

    await call(server, "list_jobs", {"view": "tracker", "status": "saved"})

    params = route.calls[0].request.url.params
    assert params["in_tracker"] == "eq.true"
    assert params["status"] == "eq.saved"


@respx.mock
async def test_get_job_gives_the_edited_description(server):
    row = {"id": "a1", "edited_title": None, "edited_company": None, "edited_description": "My notes on it.", "posting": POSTING}
    respx.get(f"{REST}/applications").mock(return_value=httpx.Response(200, json=[row]))

    job = await call(server, "get_job", {"job_id": "a1"})

    assert job["posting"]["description"] == "My notes on it."
    assert "description_hash" not in job["posting"]


@respx.mock
async def test_get_job_unknown_id(server):
    respx.get(f"{REST}/applications").mock(return_value=httpx.Response(200, json=[]))

    with pytest.raises(ToolError, match="No job"):
        await server.call_tool("get_job", {"job_id": "missing"})


@respx.mock
async def test_update_job_sends_only_what_changes(server):
    route = respx.patch(f"{REST}/applications").mock(
        return_value=httpx.Response(200, json=[{"id": "a1", "status": "closed", "not_duplicate": True}])
    )

    await call(server, "update_job", {"job_id": "a1", "status": "closed", "not_duplicate": True, "notes": "  "})

    request = route.calls[0].request
    assert request.url.params["id"] == "eq.a1"
    assert json.loads(request.content) == {"status": "closed", "notes": None, "not_duplicate": True}


async def test_update_job_needs_a_change(server):
    with pytest.raises(ToolError, match="Give a status"):
        await server.call_tool("update_job", {"job_id": "a1"})


@respx.mock
async def test_add_job_passes_the_duplicate_warning_with_its_job(server):
    respx.post(f"{AGENT}/applications/outside").mock(
        return_value=httpx.Response(
            409, json={"detail": "This job may be a duplicate.", "code": "job_possible_duplicate", "application_id": "a1"}
        )
    )

    with pytest.raises(ToolError, match=r"may already be in Jobs as job a1\. Show that job to the user"):
        await server.call_tool("add_job", {"url": "https://jobs.example.com/1"})


@respx.mock
async def test_add_job_calls_the_agent_as_the_user(server):
    route = respx.post(f"{AGENT}/applications/outside").mock(return_value=httpx.Response(201, json={"application_id": "a2"}))
    rescore = respx.post(f"{AGENT}/runs/rescore").mock(return_value=httpx.Response(202, json={"run_id": "r2"}))

    added = await call(server, "add_job", {"url": "https://jobs.example.com/1", "applied_on": "2026-11-30", "add_anyway": True})

    request = route.calls[0].request
    assert request.headers["authorization"] == "Bearer access"
    body = json.loads(request.content)
    assert (body["applied_on"], body["add_anyway"], body["status"]) == ("2026-11-30", True, "applied")
    assert json.loads(rescore.calls[0].request.content) == {"scope": "jobs"}
    assert added == {"application_id": "a2", "scoring_run_id": "r2"}


@respx.mock
async def test_analyze_job_returns_the_analysis(server):
    analysis = {"covered": [], "weak": [], "missing": []}
    respx.post(f"{AGENT}/applications/a1/gap-analysis").mock(
        return_value=httpx.Response(200, json={"gap_analysis": analysis, "usage": {}})
    )

    assert await call(server, "analyze_job", {"job_id": "a1"}) == analysis


@respx.mock
async def test_start_search_sends_the_rule(server):
    route = respx.post(f"{AGENT}/runs/search").mock(return_value=httpx.Response(202, json={"run_id": "r1"}))

    started = await call(server, "start_search", {"keywords": ["ai engineer"], "workplace_types": ["remote"]})

    body = json.loads(route.calls[0].request.content)
    assert (body["keywords"], body["workplace_types"], body["exclude"]) == (["ai engineer"], ["remote"], [])
    assert started == {"run_id": "r1"}


@respx.mock
async def test_get_resume_without_one(server):
    respx.get(f"{REST}/resumes").mock(return_value=httpx.Response(200, json=[]))

    with pytest.raises(ToolError, match="No resume"):
        await server.call_tool("get_resume", {})


async def test_signed_out_tools_say_how_to_sign_in(tmp_path):
    server = build_server(JobScout(fake_config(tmp_path), httpx.Client()))

    with pytest.raises(ToolError, match="job-scout-mcp login"):
        await server.call_tool("get_resume", {})


@respx.mock
async def test_add_job_added_anyway_sends_the_details_with_add_anyway(server):
    route = respx.post(f"{AGENT}/applications/outside").mock(
        side_effect=[
            httpx.Response(
                422,
                json={
                    "detail": "Couldn't find this job from its link. Enter its title, company and description to add it.",
                    "code": "job_link_unreadable",
                },
            ),
            httpx.Response(201, json={"application_id": "a3"}),
        ]
    )
    respx.post(f"{AGENT}/runs/rescore").mock(return_value=httpx.Response(202, json={"run_id": "r3"}))
    url = "https://gc.com/careers"

    with pytest.raises(ToolError, match="Enter its title, company and description"):
        await server.call_tool("add_job", {"url": url, "add_anyway": True})
    details = {"title": "Software Engineer, Ads", "company": "GameChanger", "description": "Build ads."}
    added = await call(server, "add_job", {"url": url, "add_anyway": True, **details})

    body = json.loads(route.calls[1].request.content)
    assert {key: body[key] for key in details} == details
    assert body["add_anyway"] is True
    assert added == {"application_id": "a3", "scoring_run_id": "r3"}


@respx.mock
async def test_add_job_keeps_the_job_when_scoring_does_not_start(server):
    respx.post(f"{AGENT}/applications/outside").mock(return_value=httpx.Response(201, json={"application_id": "a4"}))
    respx.post(f"{AGENT}/runs/rescore").mock(return_value=httpx.Response(429, json={"detail": "A run is already going."}))

    added = await call(server, "add_job", {"url": "https://jobs.example.com/4"})

    assert added == {"application_id": "a4", "scoring_error": "Added to Jobs, but scoring didn't start: A run is already going."}


@respx.mock
async def test_delete_job_gives_back_what_it_deleted(server):
    row = {"id": "a1", "status": "applied", "edited_title": "AI Engineer", "edited_company": None, "posting": POSTING}
    route = respx.delete(f"{REST}/applications").mock(return_value=httpx.Response(200, json=[row]))

    deleted = await call(server, "delete_job", {"job_id": "a1"})

    request = route.calls[0].request
    assert request.url.params["id"] == "eq.a1"
    assert request.headers["prefer"] == "return=representation"
    assert (deleted["posting"]["title"], deleted["posting"]["company"]) == ("AI Engineer", "UnitedHealth Group")


@respx.mock
async def test_delete_job_unknown_id(server):
    respx.delete(f"{REST}/applications").mock(return_value=httpx.Response(200, json=[]))

    with pytest.raises(ToolError, match="No job"):
        await server.call_tool("delete_job", {"job_id": "missing"})


@pytest.fixture
def server_as_user(tmp_path):
    config = fake_config(tmp_path)
    claims = base64.urlsafe_b64encode(json.dumps({"sub": "u1"}).encode()).decode().rstrip("=")
    session.save(config, session.Session(access_token=f"header.{claims}.signature", refresh_token="r", expires_at=time.time() + 3600))
    return build_server(JobScout(config, httpx.Client()))


@respx.mock
async def test_edit_job_saves_the_edits_and_clears_the_score_and_analysis(server):
    row = {"id": "a1", "edited_title": "AI Engineer", "edited_company": None, "posting": POSTING}
    route = respx.patch(f"{REST}/applications").mock(return_value=httpx.Response(200, json=[row]))

    edited = await call(server, "edit_job", {"job_id": "a1", "title": " AI Engineer ", "company": ""})

    assert json.loads(route.calls[0].request.content) == {
        "edited_title": "AI Engineer",
        "edited_company": None,
        "resume_id": None,
        "gap_analysis": None,
        "gap_analyzed_at": None,
    }
    assert (edited["posting"]["title"], edited["posting"]["company"]) == ("AI Engineer", "UnitedHealth Group")


async def test_edit_job_needs_a_change(server):
    with pytest.raises(ToolError, match="Give a title"):
        await server.call_tool("edit_job", {"job_id": "a1"})


@respx.mock
async def test_list_lessons_reads_the_users_own_and_recently_confirmed_ones(server):
    route = respx.get(f"{REST}/lessons").mock(return_value=httpx.Response(200, json=[{"id": "l1", "text": "No Go roles"}]))

    assert await call(server, "list_lessons") == [{"id": "l1", "text": "No Go roles"}]

    params = route.calls[0].request.url.params
    assert params["deleted_at"] == "is.null"
    assert params["or"].startswith("(source.eq.user,confirmed_at.gt.")


@respx.mock
async def test_add_lesson_saves_it_as_the_users_own(server_as_user):
    route = respx.post(f"{REST}/lessons").mock(
        return_value=httpx.Response(201, json=[{"id": "l1", "text": "No Go roles", "source": "user", "user_id": "u1"}])
    )

    added = await call(server_as_user, "add_lesson", {"text": " No Go roles "})

    assert json.loads(route.calls[0].request.content) == {"user_id": "u1", "text": "No Go roles", "source": "user"}
    assert added == {"id": "l1", "text": "No Go roles", "source": "user"}


async def test_add_lesson_keeps_to_the_length_limit(server):
    with pytest.raises(ToolError, match="under 200 characters"):
        await server.call_tool("add_lesson", {"text": "x" * 201})


@respx.mock
async def test_delete_lesson_marks_it_deleted(server):
    route = respx.patch(f"{REST}/lessons").mock(return_value=httpx.Response(200, json=[{"id": "l1", "text": "No Go roles"}]))

    assert await call(server, "delete_lesson", {"lesson_id": "l1"}) == {"id": "l1", "text": "No Go roles"}
    assert "deleted_at" in json.loads(route.calls[0].request.content)


@respx.mock
async def test_refresh_lessons_relearns_then_lists_them(server):
    refresh = respx.post(f"{AGENT}/me/lessons/refresh").mock(return_value=httpx.Response(200, json={"usage": {}}))
    respx.get(f"{REST}/lessons").mock(return_value=httpx.Response(200, json=[{"id": "l2", "text": "Prefers remote"}]))

    assert await call(server, "refresh_lessons") == {"lessons": [{"id": "l2", "text": "Prefers remote"}]}
    assert refresh.called


@respx.mock
async def test_hide_company_hides_the_exact_match(server_as_user):
    respx.get(f"{REST}/companies").mock(
        return_value=httpx.Response(200, json=[{"id": "c1", "name": "Acme"}, {"id": "c2", "name": "Acme Labs"}])
    )
    route = respx.post(f"{REST}/hidden_companies").mock(return_value=httpx.Response(201, json=[{}]))

    assert await call(server_as_user, "hide_company", {"company": "acme"}) == {"company": "Acme", "hidden": True}

    request = route.calls[0].request
    assert json.loads(request.content) == {"user_id": "u1", "company_id": "c1", "hidden": True}
    assert "resolution=merge-duplicates" in request.headers["prefer"]


@respx.mock
async def test_hide_company_asks_which_when_several_match(server):
    respx.get(f"{REST}/companies").mock(
        return_value=httpx.Response(200, json=[{"id": "c2", "name": "Acme Labs"}, {"id": "c3", "name": "Acme Robotics"}])
    )

    with pytest.raises(ToolError, match="Several companies match: Acme Labs, Acme Robotics"):
        await server.call_tool("hide_company", {"company": "acme"})


@respx.mock
async def test_list_searches_gives_recent_different_searches_and_older_daily_ones(server):
    rule, older = {"keywords": ["ai"]}, {"keywords": ["ml"]}
    runs = [
        {"id": "r2", "input": rule, "status": "done", "created_at": "2026-11-30"},
        {"id": "r1", "input": rule, "status": "done", "created_at": "2026-11-29"},
    ]
    respx.get(f"{REST}/agent_runs").mock(return_value=httpx.Response(200, json=runs))
    respx.get(f"{REST}/search_alerts").mock(
        return_value=httpx.Response(200, json=[{"id": "s1", "rule": rule}, {"id": "s2", "rule": older}])
    )
    respx.get(f"{REST}/profiles").mock(return_value=httpx.Response(200, json=[{"daily_emails": True}]))

    listed = await call(server, "list_searches")

    assert listed["daily_emails"] is True
    assert [(s["run_id"], s["alert_id"], s["daily"]) for s in listed["searches"]] == [("r2", "s1", True), (None, "s2", True)]


@respx.mock
async def test_rerun_search_starts_a_failed_search_again(server):
    rule = {"keywords": ["ai"], "web_lookup": False}
    respx.get(f"{REST}/agent_runs").mock(
        return_value=httpx.Response(200, json=[{"id": "r1", "kind": "search", "status": "failed", "input": rule}])
    )
    route = respx.post(f"{AGENT}/runs/search").mock(return_value=httpx.Response(202, json={"run_id": "r2"}))

    assert await call(server, "rerun_search", {"run_id": "r1", "web_lookup": True}) == {"run_id": "r2"}
    assert json.loads(route.calls[0].request.content) == {"keywords": ["ai"], "web_lookup": True}


@respx.mock
async def test_rerun_search_refuses_a_finished_one(server):
    respx.get(f"{REST}/agent_runs").mock(
        return_value=httpx.Response(200, json=[{"id": "r1", "kind": "search", "status": "done", "input": {"keywords": ["ai"]}}])
    )

    with pytest.raises(ToolError, match="Only failed or stopped"):
        await server.call_tool("rerun_search", {"run_id": "r1"})


@respx.mock
async def test_set_daily_email_turns_emails_on(server_as_user):
    route = respx.post(f"{REST}/profiles").mock(return_value=httpx.Response(201, json=[{}]))

    assert await call(server_as_user, "set_daily_email", {"on": True}) == {"daily_emails": True}
    assert json.loads(route.calls[0].request.content) == {"user_id": "u1", "daily_emails": True}


@respx.mock
async def test_set_daily_email_marks_a_search(server_as_user):
    rule = {"keywords": ["ai"]}
    respx.get(f"{REST}/search_alerts").mock(return_value=httpx.Response(200, json=[]))
    respx.get(f"{REST}/agent_runs").mock(return_value=httpx.Response(200, json=[{"id": "r1", "kind": "search", "input": rule}]))
    route = respx.post(f"{REST}/search_alerts").mock(return_value=httpx.Response(201, json=[{}]))

    assert await call(server_as_user, "set_daily_email", {"on": True, "run_id": "r1"}) == {"run_id": "r1", "daily": True}

    request = route.calls[0].request
    assert json.loads(request.content) == {"user_id": "u1", "rule": rule}
    assert request.url.params["on_conflict"] == "user_id,rule"


@respx.mock
async def test_set_daily_email_unmarks_an_older_search(server):
    respx.get(f"{REST}/search_alerts").mock(return_value=httpx.Response(200, json=[{"id": "s1", "rule": {}}]))
    route = respx.delete(f"{REST}/search_alerts").mock(return_value=httpx.Response(200, json=[{"id": "s1"}]))

    assert await call(server, "set_daily_email", {"on": False, "alert_id": "s1"}) == {"alert_id": "s1", "daily": False}
    assert route.calls[0].request.url.params["id"] == "eq.s1"


@respx.mock
async def test_rescore_jobs_sends_the_scope(server):
    route = respx.post(f"{AGENT}/runs/rescore").mock(return_value=httpx.Response(202, json={"run_id": "r1"}))

    assert await call(server, "rescore_jobs", {"scope": "tracker"}) == {"run_id": "r1"}
    assert json.loads(route.calls[0].request.content) == {"scope": "tracker"}


@respx.mock
async def test_stop_run_stops_it(server):
    respx.post(f"{AGENT}/runs/r1/stop").mock(return_value=httpx.Response(200, json={"status": "stopped"}))

    assert await call(server, "stop_run", {"run_id": "r1"}) == {"status": "stopped"}


@respx.mock
async def test_clear_tracker_deletes_unrated_new_matches_and_keeps_the_rest(server):
    deleted = respx.delete(f"{REST}/applications").mock(return_value=httpx.Response(200, json=[{"id": "a1"}, {"id": "a2"}]))
    kept = respx.patch(f"{REST}/applications").mock(return_value=httpx.Response(200, json=[{"id": "a3"}]))

    assert await call(server, "clear_tracker") == {"deleted": 2, "kept": 1}

    params = deleted.calls[0].request.url.params
    assert (params["in_tracker"], params["status"], params["fit_label"]) == ("eq.true", "eq.new", "is.null")
    assert json.loads(kept.calls[0].request.content) == {"in_tracker": False}


def events(*pairs: tuple[str, str]) -> list[dict[str, str]]:
    return [{"status": status, "changed_at": f"{day}T09:00:00+00:00"} for status, day in pairs]


@respx.mock
async def test_get_rejections_counts_like_insights_and_returns_the_saved_issues(server):
    jobs = [
        {"status": "rejected", "fit_score": 60, "events": events(("applied", "2026-11-01"), ("rejected", "2026-11-04"))},
        {
            "status": "rejected",
            "fit_score": 80,
            "events": events(("applied", "2026-11-01"), ("interviewing", "2026-11-10"), ("rejected", "2026-11-21")),
        },
        {"status": "offer", "fit_score": 90, "events": events(("applied", "2026-11-01"), ("interviewing", "2026-11-05"))},
        {"status": "rejected", "fit_score": 10, "events": []},
    ]
    issues = {"patterns": [{"pattern": "No AWS shown", "jobs": ["A at Acme"], "suggestion": "Add AWS work."}]}
    route = respx.get(f"{REST}/applications").mock(return_value=httpx.Response(200, json=jobs))
    respx.get(f"{REST}/profiles").mock(
        return_value=httpx.Response(200, json=[{"rejection_patterns": issues, "rejection_patterns_at": "2026-12-09T18:00:00+00:00"}])
    )

    assert await call(server, "get_rejections") == {
        "rejected": 2,
        "before_interview": 1,
        "after_interview": 1,
        "median_days_to_rejection": 11.5,
        "average_fit_score_rejected": 70.0,
        "average_fit_score_interviewed": 90.0,
        "issues": issues["patterns"],
        "issues_found_at": "2026-12-09T18:00:00+00:00",
    }
    assert route.calls[0].request.url.params["status"] == "neq.new"


@respx.mock
async def test_get_rejections_has_no_issues_before_the_first_look(server):
    respx.get(f"{REST}/applications").mock(return_value=httpx.Response(200, json=[]))
    respx.get(f"{REST}/profiles").mock(return_value=httpx.Response(200, json=[]))

    result = await call(server, "get_rejections")

    assert (result["rejected"], result["median_days_to_rejection"], result["issues"], result["issues_found_at"]) == (0, None, [], None)


@respx.mock
async def test_find_rejection_issues_looks_again_then_reads_them(server):
    look = respx.post(f"{AGENT}/me/rejections/patterns").mock(return_value=httpx.Response(200, json={"usage": {}}))
    respx.get(f"{REST}/applications").mock(return_value=httpx.Response(200, json=[]))
    respx.get(f"{REST}/profiles").mock(return_value=httpx.Response(200, json=[]))

    assert (await call(server, "find_rejection_issues"))["issues"] == []
    assert look.called
