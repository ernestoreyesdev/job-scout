from typing import Any

from app.agents.claude import parse
from app.agents.gap_analysis.prompts import GAP_STEP, GAP_SYSTEM, LINE_STEP, LINE_SYSTEM, gap_message, line_message
from app.agents.schemas import GapAnalysis, ResumeLine
from app.sources.base import Posting

MAX_TOKENS = 8000
LINE_MAX_TOKENS = 1000


class GapAnalysisError(Exception):
    pass


def analyze_gaps(client: Any, model: str, resume_text: str, posting: Posting, skills: list[str]) -> GapAnalysis:
    """
    One call that sorts the job's requirements into covered, weak and missing against the resume, naming which of
    `skills` each one asks for.
    """
    return parse(
        client,
        model=model,
        max_tokens=MAX_TOKENS,
        step=GAP_STEP,
        system=GAP_SYSTEM,
        content=gap_message(resume_text, posting, skills),
        output_format=GapAnalysis,
        error=GapAnalysisError,
        failure="Gap analysis",
    )


def resume_line(client: Any, model: str, resume_text: str, skill: str, detail: str | None) -> str:
    """One resume bullet showing `skill`, from the resume and the user's note on where they used it."""
    found: ResumeLine = parse(
        client,
        model=model,
        max_tokens=LINE_MAX_TOKENS,
        step=LINE_STEP,
        system=LINE_SYSTEM,
        content=line_message(resume_text, skill, detail),
        output_format=ResumeLine,
        error=GapAnalysisError,
        failure="Writing a resume line",
    )
    return found.line
