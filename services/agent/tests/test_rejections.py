from typing import Any

from app.agents.rejections.agent import find_patterns
from app.agents.rejections.prompts import days_to_rejection, patterns_message, rejected_line
from app.agents.schemas import RejectionPattern, RejectionPatterns
from tests.fakes import FakeParse, claude
from tests.test_lessons import FACTS

EVENTS = [
    {"status": "new", "changed_at": "2026-11-10T09:00:00+00:00"},
    {"status": "applied", "changed_at": "2026-11-14T09:00:00+00:00"},
    {"status": "rejected", "changed_at": "2026-11-23T10:00:00+00:00"},
]


def rejected_job(title: str, **fields: Any) -> dict[str, Any]:
    return {"status": "rejected", "posting": {**FACTS, "title": title}, "events": EVENTS, "fit_score": 72, **fields}


def test_days_to_rejection_counts_from_applying_and_needs_both_events():
    assert days_to_rejection(EVENTS) == 9
    assert days_to_rejection(EVENTS[:2]) is None


def test_rejected_line_carries_the_fit_and_the_days_to_the_rejection():
    line = rejected_line(rejected_job("Backend Engineer", gaps=["No AWS shown"]))

    assert line.startswith("Backend Engineer | Acme |")
    assert line.endswith("fit score 72 | gaps: No AWS shown | rejected 9 days after applying")


def test_patterns_message_numbers_rejected_jobs_and_lists_progressed_ones():
    message = patterns_message([rejected_job("A"), rejected_job("B")], [{"status": "interviewing", "posting": FACTS}])

    assert "1. A | Acme" in message and "2. B | Acme" in message
    assert "- Backend Engineer | Acme" in message and "reached interviewing" in message


def test_patterns_name_their_jobs_and_drop_themes_with_too_few():
    rejected = [rejected_job(title) for title in ("A", "B", "C", "D")]
    found = RejectionPatterns(
        patterns=[
            RejectionPattern(pattern="Senior roles asking for AWS", jobs=[1, 2, 4, 4], suggestion="Add AWS work."),
            RejectionPattern(pattern="Too few", jobs=[1, 2, 9], suggestion="Ignore."),
        ]
    )
    messages = FakeParse(found)

    result = find_patterns(claude(messages), "claude-haiku-5-5", rejected, [])

    assert result == {
        "patterns": [
            {"pattern": "Senior roles asking for AWS", "jobs": ["A at Acme", "B at Acme", "D at Acme"], "suggestion": "Add AWS work."}
        ]
    }
    [call] = messages.calls
    assert call["model"] == "claude-haiku-5-5"
