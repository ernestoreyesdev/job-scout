from typing import Any

from app.agents.claude import parse
from app.agents.job_pdf.prompts import JOB_PDF_STEP, JOB_PDF_SYSTEM, job_pdf_message
from app.agents.schemas import JobHeading

MAX_TOKENS = 1000


class JobPdfError(Exception):
    pass


def read_job_heading(client: Any, model: str, text: str) -> JobHeading:
    """One call that reads a job description's title and company."""
    return parse(
        client,
        model=model,
        max_tokens=MAX_TOKENS,
        step=JOB_PDF_STEP,
        system=JOB_PDF_SYSTEM,
        content=job_pdf_message(text),
        output_format=JobHeading,
        error=JobPdfError,
        failure="Reading the job PDF",
    )
