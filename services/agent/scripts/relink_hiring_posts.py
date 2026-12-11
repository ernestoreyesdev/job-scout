"""
Rereads the Hacker News posts behind tracked Hacker News jobs saved before roles were read on their own:
`uv run python -m scripts.relink_hiring_posts`, then again with `--apply` to save. Each post is read again,
and each tracked role found in it takes its own job board link and description when the post links to a known
board, else the company's lines and its own. Roles no longer found in their post are left as they are. Needs
ANTHROPIC_API_KEY. Point it at the hosted project by setting SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for
that project. Safe to rerun.
"""

import sys
from datetime import datetime

import anthropic
import httpx

from app.agents.hiring_threads.agent import API, HiringPost, extract_jobs, post_id, post_text
from app.agents.orchestrator import job_key
from app.config import get_settings
from app.constants import HTTP_TIMEOUT, USER_AGENT
from app.db import service_db
from app.sources.base import HACKER_NEWS, Posting, description_hash
from app.sources.http import send
from app.telemetry import recorded_claude

COLUMNS = "id,source,board,external_id,title,company,location,url,posted_at,workplace_type,linked_source"


def main() -> None:
    apply = "--apply" in sys.argv[1:]
    settings = get_settings()
    service = service_db(settings)
    tracked = service.select_all("applications", {"select": f"id,posting:postings!inner({COLUMNS})", "posting.source": f"eq.{HACKER_NEWS}"})
    saved = {row["posting"]["id"]: Posting.model_validate({**row["posting"], "description": ""}) for row in tracked}
    by_post: dict[str, list[Posting]] = {}
    for posting in saved.values():
        by_post.setdefault(post_id(posting), []).append(posting)
    print(f"{len(saved):,} tracked Hacker News jobs from {len(by_post):,} posts")
    if not by_post:
        return

    with httpx.Client(timeout=HTTP_TIMEOUT, headers={"User-Agent": USER_AGENT}) as http:
        posts = [post for post in (read_post(http, post) for post in sorted(by_post)) if post]
    with recorded_claude(service, anthropic.Anthropic(api_key=settings.anthropic_api_key)) as (client, _):
        found = extract_jobs(client, settings.discovery_model, posts)

    changed = 0
    for post in posts:
        roles = {job_key(role.company, role.title): role for role in found if post_id(role) == post.id}
        for posting in by_post[post.id]:
            role = roles.get(job_key(posting.company, posting.title))
            if role is None:
                print(f"Not found again: {posting.company} / {posting.title}")
                continue
            patch = {
                "url": role.url,
                "location": role.location,
                "workplace_type": role.workplace_type,
                "linked_source": role.linked_source,
                "description": role.description,
                "description_hash": description_hash(role.description),
            }
            changed += 1
            print(f"{posting.company} / {posting.title}: {role.linked_source or 'post lines'}, {role.url}")
            if apply:
                service.update("postings", {"id": f"eq.{posting.id}"}, patch)
    print(f"{'Updated' if apply else 'Would update'} {changed:,} jobs" + ("" if apply else "; rerun with --apply to save"))


def read_post(http: httpx.Client, post: str) -> HiringPost | None:
    """One Hacker News post by its id; None when it's gone or has no text."""
    res = send(lambda: http.get(f"{API}/items/{post}"))
    if res.status_code == 404:
        return None
    res.raise_for_status()
    item = res.json()
    if not item.get("text"):
        return None
    return HiringPost(post, post_text(item["text"]), datetime.fromisoformat(item["created_at"]))


if __name__ == "__main__":
    main()
