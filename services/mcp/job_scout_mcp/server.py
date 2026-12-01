from collections.abc import Callable
from datetime import date
from typing import Any, Literal

from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from job_scout_mcp.client import JobScout, JobScoutError
from job_scout_mcp.session import SignInError

Status = Literal["new", "rejected", "closed", "saved", "applied", "interviewing", "offer"]
OutsideStatus = Literal["applied", "interviewing", "offer", "rejected"]
WorkplaceType = Literal["onsite", "hybrid", "remote"]

LIST_COLUMNS = (
    "id,status,fit_score,fit_label,in_tracker,not_duplicate,edited_title,edited_company,created_at,updated_at,"
    "posting:postings!inner(title,company,location,url,workplace_type,posted_at,closed_at,salary_min,salary_max,"
    "salary_currency,salary_period)"
)
JOB_COLUMNS = "*,posting:postings!inner(*),events:application_events(status,changed_at)"
RUN_COLUMNS = "id,kind,input,status,error,progress,jobs_added,created_at,finished_at"

INSTRUCTIONS = """
Job Scout tracks the user's job search. Jobs are the ones they saved or applied to, or that moved past "new"; the
Tracker holds new matches from searches. A job's fit score (0-100) compares its description with the user's primary
resume. Job ids come from list_jobs.
"""


def build_server(job_scout: JobScout) -> MCPServer:
    """The Job Scout tools, each acting as the signed-in user."""
    server = MCPServer("Job Scout", instructions=INSTRUCTIONS.strip())

    @server.tool()
    def list_jobs(
        view: Literal["jobs", "tracker"] = "jobs",
        status: Status | None = None,
        company: str | None = None,
        hide_closed: bool = False,
        min_salary: int | None = None,
        limit: int = 25,
    ) -> list[dict[str, Any]]:
        """
        Lists the user's jobs, best fit first: "jobs" are the ones past new, as on the Jobs page, and "tracker" the
        Tracker's matches. company matches part of the name; min_salary keeps yearly salaries reaching it and jobs
        with no salary read yet.
        """
        params = {
            "select": LIST_COLUMNS,
            "order": "fit_score.desc.nullslast,id",
            "limit": str(min(max(limit, 1), 100)),
        }
        if view == "tracker":
            params["in_tracker"] = "eq.true"
        else:
            params["status"] = "neq.new"
        if status:
            params["status"] = f"eq.{status}"
        if company:
            params["posting.company"] = f"ilike.*{company}*"
        if hide_closed:
            params["posting.closed_at"] = "is.null"
        if min_salary:
            params["posting.or"] = f"(details_extracted_at.is.null,and(salary_period.eq.year,salary_max.gte.{min_salary}))"
        return [with_edits(row) for row in call(lambda: job_scout.select("applications", params))]

    @server.tool()
    def get_job(job_id: str) -> dict[str, Any]:
        """One job in full: its description (with the user's edits), score, strengths, gaps, gap analysis, notes and
        status changes."""
        rows = call(
            lambda: job_scout.select(
                "applications",
                {"select": JOB_COLUMNS, "id": f"eq.{job_id}", "events.order": "changed_at"},
            )
        )
        if not rows:
            raise ToolError("No job with that id.")
        job = with_edits(rows[0])
        job["posting"]["description"] = job.pop("edited_description") or job["posting"]["description"]
        job["posting"].pop("description_hash", None)
        return job

    @server.tool()
    def update_job(
        job_id: str, status: Status | None = None, notes: str | None = None, not_duplicate: bool | None = None
    ) -> dict[str, Any]:
        """
        Changes a job's status, notes (an empty string clears them) or whether it's marked not a duplicate of a job
        with the same company and title. Returns where the job ended up.
        """
        patch: dict[str, Any] = {}
        if status is not None:
            patch["status"] = status
        if notes is not None:
            patch["notes"] = notes.strip() or None
        if not_duplicate is not None:
            patch["not_duplicate"] = not_duplicate
        if not patch:
            raise ToolError("Give a status, notes or not_duplicate to change.")
        rows = call(
            lambda: job_scout.update(
                "applications", {"id": f"eq.{job_id}", "select": "id,status,in_tracker,notes,not_duplicate"}, patch
            )
        )
        if not rows:
            raise ToolError("No job with that id.")
        return rows[0]

    @server.tool()
    def add_job(
        url: str,
        status: OutsideStatus = "applied",
        applied_on: date | None = None,
        title: str | None = None,
        company: str | None = None,
        description: str | None = None,
        add_anyway: bool = False,
    ) -> dict[str, Any]:
        """
        Adds a job the user applied to outside the app, by its link, then starts scoring their Jobs; get_search follows
        the scoring run. When Job Scout can't read the link
        it asks for the title, company and description; pass them on a second call. When the job may already be on
        Jobs the error names that job's id; show it to the user and pass add_anyway only if they confirm, and again on
        the call that gives the details if Job Scout then asks for them.
        """
        body = {
            "url": url,
            "status": status,
            "applied_on": applied_on.isoformat() if applied_on else None,
            "title": title,
            "company": company,
            "description": description,
            "add_anyway": add_anyway,
        }
        added = call(lambda: job_scout.agent("/applications/outside", body))
        try:
            scoring = job_scout.agent("/runs/rescore", {"scope": "jobs"})
        except (JobScoutError, SignInError) as error:
            return {**added, "scoring_error": f"Added to Jobs, but scoring didn't start: {error}"}
        return {**added, "scoring_run_id": scoring["run_id"]}

    @server.tool()
    def analyze_job(job_id: str) -> dict[str, Any]:
        """Sorts a job's requirements against the resume into covered, weak and missing, with what to say about each.
        It calls Claude on the user's account, so run it when asked."""
        return call(lambda: job_scout.agent(f"/applications/{job_id}/gap-analysis"))["gap_analysis"]

    @server.tool()
    def start_search(
        keywords: list[str],
        company: str | None = None,
        location: str | None = None,
        workplace_types: list[WorkplaceType] | None = None,
        exclude: list[str] | None = None,
        posted_within_days: Literal[1, 3, 7, 14, 30] | None = None,
        limit: int = 10,
        min_score: int | None = None,
    ) -> dict[str, Any]:
        """
        Starts a search for jobs whose title has the keywords, across every company or one, and scores up to limit
        (at most 25) against the resume. New matches go to the Tracker. Returns the run id for get_search.
        """
        body = {
            "keywords": keywords,
            "company": company,
            "location": location,
            "workplace_types": workplace_types or [],
            "exclude": exclude or [],
            "posted_within_days": posted_within_days,
            "limit": limit,
            "min_score": min_score,
        }
        return call(lambda: job_scout.agent("/runs/search", body))

    @server.tool()
    def get_search(run_id: str) -> dict[str, Any]:
        """A search's or scoring run's status, progress and how many jobs it added; list_jobs with view "tracker" shows
        a search's jobs once it's done."""
        rows = call(lambda: job_scout.select("agent_runs", {"select": RUN_COLUMNS, "id": f"eq.{run_id}"}))
        if not rows:
            raise ToolError("No search with that id.")
        return rows[0]

    @server.tool()
    def get_resume() -> dict[str, Any]:
        """The text of the user's primary resume, the one jobs are scored against."""
        rows = call(lambda: job_scout.select("resumes", {"select": "file_name,text", "is_primary": "eq.true"}))
        if not rows:
            raise ToolError("No resume uploaded yet.")
        return rows[0]

    @server.tool()
    def delete_job(job_id: str) -> dict[str, Any]:
        """Deletes a job from the user's Jobs or Tracker for good, with its notes and status history. Confirm with the
        user first. Returns the deleted job's title and company."""
        rows = call(
            lambda: job_scout.delete(
                "applications",
                {"id": f"eq.{job_id}", "select": "id,status,edited_title,edited_company,posting:postings(title,company)"},
            )
        )
        if not rows:
            raise ToolError("No job with that id.")
        return with_edits(rows[0])

    return server


def call[T](request: Callable[[], T]) -> T:
    """Runs a request, turning Job Scout's refusals and sign-in problems into messages the model can read."""
    try:
        return request()
    except (JobScoutError, SignInError) as error:
        raise ToolError(str(error)) from None


def with_edits(row: dict[str, Any]) -> dict[str, Any]:
    """A job with the title and company the user edited in place of the posting's."""
    posting = dict(row["posting"])
    posting["title"] = row.pop("edited_title", None) or posting["title"]
    posting["company"] = row.pop("edited_company", None) or posting["company"]
    return {**row, "posting": posting}
