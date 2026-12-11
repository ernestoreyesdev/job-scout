import logging
import re
import threading
import time
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import httpx

from app.agents.claude import parse
from app.agents.hiring_threads.prompts import EXTRACTION_STEP, EXTRACTION_SYSTEM, extraction_message
from app.agents.schemas import HiringJob, HiringJobs
from app.constants import HTTP_TIMEOUT, USER_AGENT
from app.sources import board_from_url, describe, fetch_board, job_at_link, job_from_link
from app.sources.base import HACKER_NEWS, Posting
from app.sources.http import send
from app.sources.text import html_to_text
from app.telemetry import ContextThreadPool

logger = logging.getLogger("agent")

API = "https://hn.algolia.com/api/v1"
POST_URL = "https://news.ycombinator.com/item?id={}"
# Recent whoishiring stories searched for the THREADS hiring threads.
THREAD_SEARCH_HITS = 10
MAX_TOKENS = 8000
THREAD_TITLE = "Ask HN: Who is hiring?"
# Monthly threads read, newest first; the latest one is thin early in the month.
THREADS = 2
POSTS_PER_CALL = 10
CALL_CONCURRENCY = 4
LINK_CONCURRENCY = 4
ANCHOR = re.compile(r'<a\s[^>]*href="([^"]+)"[^>]*>.*?</a>', re.DOTALL)
# Threads read within this long are served from memory.
CACHE_SECONDS = 60 * 60

_cache: list[tuple[float, list["HiringPost"]]] = []
_http = httpx.Client(timeout=HTTP_TIMEOUT, headers={"User-Agent": USER_AGENT})
_cache_lock = threading.Lock()


@dataclass
class HiringPost:
    id: str
    text: str
    posted_at: datetime


def recent_posts(http: httpx.Client | None = None) -> list[HiringPost]:
    """Top-level posts of the latest 'Ask HN: Who is hiring?' threads, read through HN's public Algolia API with the shared retries."""
    http = http or _http
    res = send(lambda: http.get(f"{API}/search_by_date", params={"tags": "story,author_whoishiring", "hitsPerPage": str(THREAD_SEARCH_HITS)}))
    res.raise_for_status()
    threads = [hit["objectID"] for hit in res.json()["hits"] if hit["title"].startswith(THREAD_TITLE)][:THREADS]

    def thread_posts(thread: str) -> list[HiringPost]:
        item = send(lambda: http.get(f"{API}/items/{thread}"))
        item.raise_for_status()
        return [
            HiringPost(str(child["id"]), post_text(child["text"]), datetime.fromisoformat(child["created_at"]))
            for child in item.json()["children"]
            if child.get("text")
        ]

    with ContextThreadPool(max_workers=THREADS) as pool:
        return [post for posts in pool.map(thread_posts, threads) for post in posts]


def extract_jobs(client: Any, model: str, posts: list[HiringPost]) -> list[Posting]:
    """
    Lists the roles in each post, POSTS_PER_CALL posts per call with calls run in
    parallel. A batch that fails is skipped, so its posts are read again next time.
    """
    batches = [posts[i : i + POSTS_PER_CALL] for i in range(0, len(posts), POSTS_PER_CALL)]
    with ContextThreadPool(max_workers=CALL_CONCURRENCY) as pool:
        found = list(pool.map(lambda batch: _extract(client, model, batch), batches))
    return [posting for postings in found for posting in postings]


def _extract(client: Any, model: str, posts: list[HiringPost]) -> list[Posting]:
    try:
        found: HiringJobs = parse(
            client,
            model=model,
            max_tokens=MAX_TOKENS,
            step=EXTRACTION_STEP,
            system=EXTRACTION_SYSTEM,
            content=extraction_message([post.text for post in posts]),
            output_format=HiringJobs,
            error=RuntimeError,
            failure="Reading hiring posts",
        )
    except Exception as error:
        logger.warning("reading hiring posts failed: %s", error)
        return []

    roles: dict[int, int] = {}
    postings = []
    links: list[str | None] = []
    for job in found.jobs:
        if not valid(job, posts):
            continue
        post = posts[job.post]
        roles[job.post] = roles.get(job.post, 0) + 1
        postings.append(
            Posting(
                source=HACKER_NEWS,
                board=re.sub(r"[^a-z0-9]+", "-", job.company.lower()).strip("-") or "unknown",
                external_id=f"{post.id}-{roles[job.post]}",
                title=job.title.strip(),
                company=job.company.strip(),
                location=job.location,
                url=POST_URL.format(post.id),
                description=role_text(post.text, job.lines),
                posted_at=post.posted_at,
                workplace_type=job.workplace_type,
            )
        )
        links.append(job.link if job.link and job.link in post.text else None)
    with ContextThreadPool(max_workers=LINK_CONCURRENCY) as pool:
        return list(pool.map(linked, postings, links))


def post_id(posting: Posting) -> str:
    """The Hacker News post a role was read from."""
    return posting.external_id.split("-")[0]


def cached_recent_posts() -> list[HiringPost]:
    """recent_posts, reused for CACHE_SECONDS."""
    with _cache_lock:
        if _cache and time.monotonic() - _cache[0][0] < CACHE_SECONDS:
            return _cache[0][1]
    posts = recent_posts()
    with _cache_lock:
        _cache[:] = [(time.monotonic(), posts)]
    return posts


def post_text(content: str) -> str:
    """A post's plain text, with each link written out in full where Hacker News shortens its label."""
    return html_to_text(ANCHOR.sub(r"\1", content))


def role_text(text: str, lines: list[int]) -> str:
    """The post's lines numbered in `lines`, in post order, or the whole post when none of them exist."""
    all_lines = text.splitlines()
    kept = [all_lines[number - 1] for number in sorted(set(lines)) if 1 <= number <= len(all_lines)]
    return "\n".join(kept) or text


def valid(job: HiringJob, posts: list[HiringPost]) -> bool:
    return 0 <= job.post < len(posts) and bool(job.company.strip()) and bool(job.title.strip())


def linked(posting: Posting, link: str | None) -> Posting:
    """
    The role read from its own job board link: that posting's link, location and description, kept as a Hacker News
    role so its post counts as read. The role as the post states it when the link isn't on a known board or can't be read.
    """
    bare = link.split("#")[0].split("?")[0].rstrip("/") if link else ""
    board = board_from_url(bare) if bare else None
    if not board:
        return posting
    source, slug = board
    try:
        listed = fetch_board(source, slug, posting.company)
        match = job_at_link(source, listed, bare) or job_from_link(source, slug, bare, posting.company)
        description = describe(match) if match else ""
    except Exception as error:
        logger.info("reading a hiring post's job link failed: %s", error)
        return posting
    if not match or not description:
        return posting
    return posting.model_copy(
        update={
            "url": match.url or bare,
            "location": match.location or posting.location,
            "workplace_type": match.workplace_type or posting.workplace_type,
            "description": description,
            "linked_source": source,
        }
    )
