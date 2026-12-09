from typing import Any

from app.agents.claude import parse
from app.agents.lessons.agent import JOB_FACTS
from app.agents.rejections.prompts import MIN_PATTERN_JOBS, PATTERNS_STEP, PATTERNS_SYSTEM, patterns_message
from app.agents.schemas import RejectionPatterns
from app.db import Rest

MAX_TOKENS = 4000
# Most recently updated jobs read for patterns, per group.
MAX_PATTERN_JOBS = 100
PROGRESSED_STATUSES = ("interviewing", "offer")


class RejectionError(Exception):
    pass


def pattern_jobs(user: Rest) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """The user's rejected jobs and the ones that reached an interview or offer, newest first, with their posting facts."""
    columns = (
        "status,fit_score,gaps,"
        f"events:application_events(status,changed_at),posting:postings({JOB_FACTS})"
    )
    jobs = user.select(
        "applications",
        {
            "select": columns,
            "status": f"in.(rejected,{','.join(PROGRESSED_STATUSES)})",
            "order": "updated_at.desc",
            "limit": str(2 * MAX_PATTERN_JOBS),
        },
    )
    rejected = [job for job in jobs if job["status"] == "rejected"][:MAX_PATTERN_JOBS]
    progressed = [job for job in jobs if job["status"] != "rejected"][:MAX_PATTERN_JOBS]
    return rejected, progressed


def find_patterns(
    client: Any, model: str, rejected: list[dict[str, Any]], progressed: list[dict[str, Any]], current: list[dict[str, Any]]
) -> dict[str, Any]:
    """
    One call for the themes shared by MIN_PATTERN_JOBS or more rejected jobs, each with the jobs that show it named
    as "Title at Company". Themes with fewer jobs, after dropping numbers that match no job, are left out. A theme that
    keeps a current issue takes that issue's wording and suggestion, once per issue, and the new signals.
    """
    found = parse(
        client,
        model=model,
        max_tokens=MAX_TOKENS,
        step=PATTERNS_STEP,
        system=PATTERNS_SYSTEM,
        content=patterns_message(rejected, progressed, current),
        output_format=RejectionPatterns,
        error=RejectionError,
        failure="Rejection patterns",
    )
    patterns = []
    kept: set[int] = set()
    for pattern in found.patterns:
        numbers = sorted({n for n in pattern.jobs if 1 <= n <= len(rejected)})
        if len(numbers) < MIN_PATTERN_JOBS:
            continue
        names = [f"{rejected[n - 1]['posting']['title']} at {rejected[n - 1]['posting']['company']}" for n in numbers]
        text, suggestion = pattern.pattern, pattern.suggestion
        if pattern.keeps is not None and 1 <= pattern.keeps <= len(current) and pattern.keeps not in kept:
            kept.add(pattern.keeps)
            text, suggestion = current[pattern.keeps - 1]["pattern"], current[pattern.keeps - 1]["suggestion"]
        patterns.append({"pattern": text, "jobs": names, "suggestion": suggestion, "signals": pattern.signals.model_dump()})
    return {"patterns": patterns}
