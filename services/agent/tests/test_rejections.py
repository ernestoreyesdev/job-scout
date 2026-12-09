from typing import Any

from app.agents.rejections.agent import find_patterns
from app.agents.rejections.prompts import days_to_rejection, patterns_message, rejected_line
from app.agents.schemas import RejectionPattern, RejectionPatterns, RejectionSignals
from tests.fakes import FakeParse, claude
from tests.test_lessons import FACTS

EVENTS = [
    {"status": "new", "changed_at": "2026-11-10T09:00:00+00:00"},
    {"status": "applied", "changed_at": "2026-11-14T09:00:00+00:00"},
    {"status": "rejected", "changed_at": "2026-11-23T10:00:00+00:00"},
]


NO_SIGNALS = RejectionSignals(tools=[], min_years=None, title_words=[])
EMPTY = NO_SIGNALS.model_dump()


def rejected_job(title: str, **fields: Any) -> dict[str, Any]:
    return {"status": "rejected", "posting": {**FACTS, "title": title}, "events": EVENTS, "fit_score": 72, **fields}


def test_days_to_rejection_counts_from_applying_and_needs_both_events():
    assert days_to_rejection(EVENTS) == 9
    assert days_to_rejection(EVENTS[:2]) is None


def test_rejected_line_carries_the_fit_and_the_days_to_the_rejection():
    line = rejected_line(rejected_job("Backend Engineer", gaps=["No AWS shown"]))

    assert line.startswith("Backend Engineer | Acme |")
    assert line.endswith("fit score 72 | gaps: No AWS shown | rejected 9 days after applying")


def test_patterns_message_numbers_current_issues_and_rejected_jobs_and_lists_progressed_ones():
    message = patterns_message(
        [rejected_job("A"), rejected_job("B")],
        [{"status": "interviewing", "posting": FACTS}],
        [{"pattern": "No AWS shown", "jobs": [], "suggestion": "Add AWS work."}],
    )

    assert "<current_issues>\n1. No AWS shown | try: Add AWS work.\n</current_issues>" in message
    assert "1. A | Acme" in message and "2. B | Acme" in message
    assert "- Backend Engineer | Acme" in message and "reached interviewing" in message


def test_patterns_name_their_jobs_and_drop_themes_with_too_few():
    rejected = [rejected_job(title) for title in ("A", "B", "C", "D")]
    found = RejectionPatterns(
        patterns=[
            RejectionPattern(pattern="Senior roles asking for AWS", jobs=[1, 2, 4, 4], suggestion="Add AWS work.", keeps=None, signals=NO_SIGNALS),
            RejectionPattern(pattern="Too few", jobs=[1, 2, 9], suggestion="Ignore.", keeps=None, signals=NO_SIGNALS),
        ]
    )
    messages = FakeParse(found)

    result = find_patterns(claude(messages), "claude-haiku-5-5", rejected, [], [])

    assert result == {
        "patterns": [
            {
                "pattern": "Senior roles asking for AWS",
                "jobs": ["A at Acme", "B at Acme", "D at Acme"],
                "suggestion": "Add AWS work.",
                "signals": EMPTY,
            }
        ]
    }
    [call] = messages.calls
    assert call["model"] == "claude-haiku-5-5"


def test_a_kept_issue_keeps_its_wording_once_takes_the_new_signals_and_an_unknown_number_reads_as_new():
    aws = RejectionSignals(tools=["AWS"], min_years=5, title_words=["Senior"])
    rejected = [rejected_job(title) for title in ("A", "B", "C")]
    current = [{"pattern": "No AWS shown", "jobs": ["A at Acme"], "suggestion": "Add AWS work."}]
    found = RejectionPatterns(
        patterns=[
            RejectionPattern(pattern="AWS experience missing", jobs=[1, 2, 3], suggestion="Show AWS.", keeps=1, signals=aws),
            RejectionPattern(pattern="AWS again", jobs=[1, 2, 3], suggestion="Repeat.", keeps=1, signals=NO_SIGNALS),
            RejectionPattern(pattern="Too senior", jobs=[1, 2, 3], suggestion="Aim lower.", keeps=7, signals=NO_SIGNALS),
        ]
    )

    result = find_patterns(claude(FakeParse(found)), "claude-haiku-5-5", rejected, [], current)

    jobs = ["A at Acme", "B at Acme", "C at Acme"]
    assert result["patterns"] == [
        {"pattern": "No AWS shown", "jobs": jobs, "suggestion": "Add AWS work.", "signals": aws.model_dump()},
        {"pattern": "AWS again", "jobs": jobs, "suggestion": "Repeat.", "signals": EMPTY},
        {"pattern": "Too senior", "jobs": jobs, "suggestion": "Aim lower.", "signals": EMPTY},
    ]

