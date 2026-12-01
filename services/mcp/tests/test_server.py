import json
from typing import Any

import httpx
import pytest
import respx
from mcp.server.mcpserver.exceptions import ToolError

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

    with pytest.raises(ToolError, match=r"may be a duplicate\. \(job id a1\)"):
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
