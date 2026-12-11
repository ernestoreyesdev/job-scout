from datetime import UTC, datetime

import httpx
import respx

from app.agents.hiring_threads import agent
from app.agents.hiring_threads.agent import API, HiringPost, extract_jobs, post_text, recent_posts
from app.agents.schemas import HiringJob, HiringJobs
from app.sources.base import Posting
from tests.fakes import FakeParse, claude

WHEN = datetime(2026, 10, 1, 15, 1, tzinfo=UTC)


@respx.mock
def test_recent_posts_reads_the_latest_hiring_threads():
    respx.get(f"{API}/search_by_date").mock(
        return_value=httpx.Response(
            200,
            json={
                "hits": [
                    {"objectID": "3", "title": "Ask HN: Who wants to be hired? (November 2026)"},
                    {"objectID": "2", "title": "Ask HN: Who is hiring? (November 2026)"},
                    {"objectID": "1", "title": "Ask HN: Who is hiring? (October 2026)"},
                ]
            },
        )
    )
    child = {"id": 21, "text": "Acme | Engineer | <i>Remote</i>", "created_at": "2026-10-01T15:01:00.000Z"}
    respx.get(f"{API}/items/2").mock(return_value=httpx.Response(200, json={"children": [child, {"id": 22, "text": None}]}))
    respx.get(f"{API}/items/1").mock(return_value=httpx.Response(200, json={"children": []}))

    [post] = recent_posts()

    assert (post.id, post.text, post.posted_at) == ("21", "Acme | Engineer | Remote", WHEN)


def test_extract_jobs_numbers_each_posts_roles_and_drops_bad_entries():
    jobs = [
        HiringJob(post=0, company="Prairie Learn", title="Backend Engineer", location="Remote (US)", workplace_type="remote", link=None, lines=[]),
        HiringJob(post=0, company="Prairie Learn", title="Frontend Engineer", location=None, workplace_type=None, link=None, lines=[]),
        HiringJob(post=5, company="Ghost", title="Engineer", location=None, workplace_type=None, link=None, lines=[]),
    ]
    backend, frontend = extract_jobs(claude(FakeParse(HiringJobs(jobs=jobs))), "claude-haiku-5-5", [HiringPost("21", "PrairieLearn is hiring", WHEN)])

    assert (backend.source, backend.board, backend.external_id) == ("hackernews", "prairie-learn", "21-1")
    assert backend.url == "https://news.ycombinator.com/item?id=21" and backend.description == "PrairieLearn is hiring"
    assert backend.workplace_type == "remote" and backend.posted_at == WHEN
    assert frontend.external_id == "21-2"


CURAI = "Curai | Remote (US)\nWe build AI agents for primary care.\n* Full-Stack: https://jobs.lever.co/curai/aaa\n* Agentic AI: https://jobs.lever.co/curai/bbb"


def role(title: str, link: str | None, lines: list[int]) -> HiringJob:
    return HiringJob(post=0, company="Curai", title=title, location="Remote (US)", workplace_type="remote", link=link, lines=lines)


def board_job(url: str) -> Posting:
    return Posting(
        source="lever",
        board="curai",
        external_id=url.rsplit("/", 1)[-1],
        title="Sr Software Engineer, Agentic AI",
        company="Curai",
        location="Remote - US",
        url=url,
        description="Build the agent workflows behind patient care.",
        posted_at=None,
    )


def test_post_text_writes_out_links_hacker_news_shortens():
    html = 'Apply: <a href="https:&#x2F;&#x2F;jobs.lever.co&#x2F;curai&#x2F;bbb-long-id" rel="nofollow">https:&#x2F;&#x2F;jobs.lever.co&#x2F;curai&#x2F;bbb...</a>'

    assert post_text(html) == "Apply: https://jobs.lever.co/curai/bbb-long-id"


def test_a_role_without_a_readable_link_keeps_only_the_company_lines_and_its_own():
    jobs = HiringJobs(jobs=[role("Full-Stack", None, [1, 2, 3])])

    [posting] = extract_jobs(claude(FakeParse(jobs)), "claude-haiku-5-5", [HiringPost("21", CURAI, WHEN)])

    assert posting.description == "Curai | Remote (US)\nWe build AI agents for primary care.\n* Full-Stack: https://jobs.lever.co/curai/aaa"
    assert posting.url == "https://news.ycombinator.com/item?id=21" and posting.linked_source is None


def test_a_role_linking_to_a_known_board_takes_that_postings_link_and_description(monkeypatch):
    link = "https://jobs.lever.co/curai/bbb"
    monkeypatch.setattr(agent, "fetch_board", lambda source, board, company: [board_job(link)])
    jobs = HiringJobs(jobs=[role("Agentic AI", link, [1, 2, 4])])

    [posting] = extract_jobs(claude(FakeParse(jobs)), "claude-haiku-5-5", [HiringPost("21", CURAI, WHEN)])

    assert (posting.source, posting.external_id, posting.posted_at) == ("hackernews", "21-1", WHEN)
    assert posting.url == link and posting.linked_source == "lever"
    assert posting.description == "Build the agent workflows behind patient care." and posting.location == "Remote - US"


def test_a_link_the_post_does_not_contain_or_that_cannot_be_read_is_ignored(monkeypatch):
    def unreachable(source: str, board: str, company: str) -> list[Posting]:
        raise httpx.ConnectError("down")

    monkeypatch.setattr(agent, "fetch_board", unreachable)
    jobs = HiringJobs(jobs=[role("Agentic AI", "https://jobs.lever.co/curai/bbb", [4]), role("Made up", "https://jobs.lever.co/curai/zzz", [1])])

    linked, invented = extract_jobs(claude(FakeParse(jobs)), "claude-haiku-5-5", [HiringPost("21", CURAI, WHEN)])

    assert linked.description == "* Agentic AI: https://jobs.lever.co/curai/bbb" and linked.linked_source is None
    assert invented.url == "https://news.ycombinator.com/item?id=21" and invented.linked_source is None
