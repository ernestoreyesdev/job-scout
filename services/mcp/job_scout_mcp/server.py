from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from statistics import median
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
LESSON_FADE_DAYS = 60
MAX_LESSON_LENGTH = 200
DAILY_SEARCH_CHOICES = 5
DAILY_SEARCH_SCAN = 50
FUNNEL_STAGES = ("applied", "interviewing", "offer")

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

    @server.tool()
    def edit_job(
        job_id: str, title: str | None = None, company: str | None = None, description: str | None = None
    ) -> dict[str, Any]:
        """
        Sets the user's own title, company or description for a job, shown in place of the posting's; an empty string
        goes back to the posting's. Its score and gap analysis are out of date until it's scored again.
        """
        fields = {"edited_title": title, "edited_company": company, "edited_description": description}
        patch: dict[str, Any] = {key: value.strip() or None for key, value in fields.items() if value is not None}
        if not patch:
            raise ToolError("Give a title, company or description to change.")
        patch |= {"resume_id": None, "gap_analysis": None, "gap_analyzed_at": None}
        rows = call(
            lambda: job_scout.update(
                "applications",
                {"id": f"eq.{job_id}", "select": "id,edited_title,edited_company,posting:postings(title,company)"},
                patch,
            )
        )
        if not rows:
            raise ToolError("No job with that id.")
        return with_edits(rows[0])

    @server.tool()
    def list_lessons() -> list[dict[str, Any]]:
        """
        What scoring takes into account about the user, oldest first: their own preferences (source "user") and
        what Job Scout learned from their ratings and statuses, while confirmed in the last 60 days.
        """
        cutoff = (datetime.now(UTC) - timedelta(days=LESSON_FADE_DAYS)).isoformat()
        return call(
            lambda: job_scout.select(
                "lessons",
                {
                    "select": "id,text,source,confirmed_at,created_at",
                    "deleted_at": "is.null",
                    "or": f"(source.eq.user,confirmed_at.gt.{cutoff})",
                    "order": "created_at",
                },
            )
        )

    @server.tool()
    def add_lesson(text: str) -> dict[str, Any]:
        """Adds a preference in the user's words for scoring to follow, such as "No jobs that need a security
        clearance"."""
        lesson = text.strip()
        if not lesson:
            raise ToolError('Write a preference, such as "No jobs that need a security clearance".')
        if len(lesson) > MAX_LESSON_LENGTH:
            raise ToolError(f"Keep it under {MAX_LESSON_LENGTH} characters.")
        rows = call(lambda: job_scout.insert("lessons", {"user_id": job_scout.user_id(), "text": lesson, "source": "user"}))
        return {key: rows[0][key] for key in ("id", "text", "source")}

    @server.tool()
    def delete_lesson(lesson_id: str) -> dict[str, Any]:
        """Removes a lesson; a learned one isn't learned again."""
        rows = call(
            lambda: job_scout.update(
                "lessons", {"id": f"eq.{lesson_id}", "select": "id,text"}, {"deleted_at": datetime.now(UTC).isoformat()}
            )
        )
        if not rows:
            raise ToolError("No lesson with that id.")
        return rows[0]

    @server.tool()
    def refresh_lessons() -> dict[str, Any]:
        """Learns the lessons again from the user's ratings and statuses now. It calls Claude on the user's account, so
        run it when asked."""
        call(lambda: job_scout.agent("/me/lessons/refresh"))
        return {"lessons": list_lessons()}

    @server.tool()
    def hide_company(company: str, hidden: bool = True) -> dict[str, Any]:
        """Hides a company from the user's searches across all companies, or shows it again with hidden false. company
        matches part of the name in Job Scout's company directory."""
        companies = call(
            lambda: job_scout.select(
                "companies", {"select": "id,name", "name": f"ilike.*{company.strip()}*", "order": "name", "limit": "20"}
            )
        )
        exact = [row for row in companies if row["name"].lower() == company.strip().lower()]
        matches = exact or companies
        if not matches:
            raise ToolError("No company by that name in the directory.")
        if len(matches) > 1:
            raise ToolError(f"Several companies match: {', '.join(row['name'] for row in matches)}. Name one exactly.")
        found = matches[0]
        call(
            lambda: job_scout.insert(
                "hidden_companies",
                {"user_id": job_scout.user_id(), "company_id": found["id"], "hidden": hidden},
                resolution="merge-duplicates",
            )
        )
        return {"company": found["name"], "hidden": hidden}

    @server.tool()
    def list_searches() -> dict[str, Any]:
        """
        The user's last 5 different searches, then any older search marked for the daily email, and whether daily
        emails are on. A marked search runs each morning and emails its new strong matches while daily emails are on.
        """
        runs = call(
            lambda: job_scout.select(
                "agent_runs",
                {"select": RUN_COLUMNS, "kind": "eq.search", "order": "created_at.desc", "limit": str(DAILY_SEARCH_SCAN)},
            )
        )
        alerts = call(lambda: job_scout.select("search_alerts", {"select": "id,rule", "order": "created_at"}))
        profiles = call(lambda: job_scout.select("profiles", {"select": "daily_emails"}))
        recent: list[dict[str, Any]] = []
        for run in runs:
            if len(recent) == DAILY_SEARCH_CHOICES:
                break
            if not any(seen["input"] == run["input"] for seen in recent):
                recent.append(run)
        searches = [
            {
                "run_id": run["id"],
                "alert_id": next((alert["id"] for alert in alerts if alert["rule"] == run["input"]), None),
                "rule": run["input"],
                "status": run["status"],
                "created_at": run["created_at"],
            }
            for run in recent
        ]
        searches += [
            {"run_id": None, "alert_id": alert["id"], "rule": alert["rule"]}
            for alert in alerts
            if not any(run["input"] == alert["rule"] for run in recent)
        ]
        for search in searches:
            search["daily"] = search["alert_id"] is not None
        return {"daily_emails": bool(profiles and profiles[0]["daily_emails"]), "searches": searches}

    @server.tool()
    def rerun_search(run_id: str, web_lookup: bool = False) -> dict[str, Any]:
        """Starts a failed or stopped search again with the same rule; web_lookup also looks its company up on the web.
        Returns the new run id for get_search."""
        rows = call(lambda: job_scout.select("agent_runs", {"select": RUN_COLUMNS, "id": f"eq.{run_id}"}))
        if not rows or rows[0]["kind"] != "search":
            raise ToolError("No search with that id.")
        previous = rows[0]
        if previous["status"] not in ("failed", "stopped"):
            raise ToolError("Only failed or stopped searches can be re-run. Start a new search with the same rule instead.")
        rule = previous["input"]
        if not rule.get("keywords"):
            raise ToolError("This search has no keywords. Start a new one instead.")
        return call(lambda: job_scout.agent("/runs/search", {**rule, "web_lookup": web_lookup or rule.get("web_lookup", False)}))

    @server.tool()
    def set_daily_email(on: bool, run_id: str | None = None, alert_id: str | None = None) -> dict[str, Any]:
        """
        With a search from list_searches (its run_id, or alert_id for an older one), marks it to run each morning or
        unmarks it. With neither, turns the user's daily emails on or off; their marked searches stay marked either way.
        """
        if run_id is None and alert_id is None:
            call(
                lambda: job_scout.insert(
                    "profiles", {"user_id": job_scout.user_id(), "daily_emails": on}, resolution="merge-duplicates"
                )
            )
            return {"daily_emails": on}
        alerts = call(lambda: job_scout.select("search_alerts", {"select": "id,rule"}))
        if run_id is None:
            if on:
                raise ToolError("Re-run this search first, then mark it by its run id.")
            call(lambda: job_scout.delete("search_alerts", {"id": f"eq.{alert_id}"}))
            return {"alert_id": alert_id, "daily": False}
        runs = call(lambda: job_scout.select("agent_runs", {"select": "id,kind,input", "id": f"eq.{run_id}"}))
        if not runs or runs[0]["kind"] != "search":
            raise ToolError("No search with that id.")
        alert = next((row for row in alerts if row["rule"] == runs[0]["input"]), None)
        if on and not alert:
            call(
                lambda: job_scout.insert(
                    "search_alerts",
                    {"user_id": job_scout.user_id(), "rule": runs[0]["input"]},
                    {"on_conflict": "user_id,rule"},
                    resolution="ignore-duplicates",
                )
            )
        if not on and alert:
            call(lambda: job_scout.delete("search_alerts", {"id": f"eq.{alert['id']}"}))
        return {"run_id": run_id, "daily": on}

    @server.tool()
    def rescore_jobs(scope: Literal["jobs", "tracker"] = "jobs") -> dict[str, Any]:
        """Scores again the jobs on Jobs or the Tracker that were scored against an older resume. It calls Claude on
        the user's account. Returns the run id for get_search."""
        return call(lambda: job_scout.agent("/runs/rescore", {"scope": scope}))

    @server.tool()
    def stop_run(run_id: str) -> dict[str, Any]:
        """Stops a queued or running search or scoring run; jobs it already added stay."""
        return call(lambda: job_scout.agent(f"/runs/{run_id}/stop"))

    @server.tool()
    def clear_tracker() -> dict[str, int]:
        """
        Empties the Tracker for good: unrated new matches are deleted, and rated ones and jobs past new leave it and
        stay under Jobs. Confirm with the user first. Returns how many were deleted and kept.
        """
        deleted = call(
            lambda: job_scout.delete(
                "applications",
                {"in_tracker": "eq.true", "status": "eq.new", "fit_label": "is.null", "select": "id"},
            )
        )
        kept = call(lambda: job_scout.update("applications", {"in_tracker": "eq.true", "select": "id"}, {"in_tracker": False}))
        return {"deleted": len(deleted), "kept": len(kept)}

    @server.tool()
    def get_rejections() -> dict[str, Any]:
        """
        How the user's applications are being rejected, as the Insights page shows it: applied jobs now rejected,
        before or after an interview, the median days from applying to the rejection, the average fit score of rejected
        jobs and of jobs that reached an interview, and the issues last found across rejected jobs, each with what to
        try and the roles it affected.
        """
        jobs = call(
            lambda: job_scout.select(
                "applications", {"select": "status,fit_score,events:application_events(status,changed_at)", "status": "neq.new"}
            )
        )
        profile = call(lambda: job_scout.select("profiles", {"select": "rejection_patterns,rejection_patterns_at"}))
        saved = profile[0] if profile else {}
        return {
            **rejection_stats(jobs),
            "issues": (saved.get("rejection_patterns") or {}).get("patterns", []),
            "issues_found_at": saved.get("rejection_patterns_at"),
        }

    @server.tool()
    def find_rejection_issues() -> dict[str, Any]:
        """Looks again for issues shared by the user's rejected jobs, keeping the wording of ones still supported. It
        needs 3 rejected jobs and calls Claude on the user's account, so run it when asked."""
        call(lambda: job_scout.agent("/me/rejections/patterns"))
        return get_rejections()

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


def rejection_stats(jobs: list[dict[str, Any]]) -> dict[str, Any]:
    """
    The Insights rejection numbers: a job counts as rejected when it was applied to and its status is rejected, and as
    interviewed when it reached an interview and isn't rejected.
    """
    rejected, interviewed, days = [], [], []
    for job in jobs:
        events = job.get("events") or []
        statuses = [job["status"], *(event["status"] for event in events)]
        furthest = max((FUNNEL_STAGES.index(status) for status in statuses if status in FUNNEL_STAGES), default=-1)
        if furthest >= 0 and job["status"] == "rejected":
            rejected.append((job, furthest))
            applied = [event["changed_at"] for event in events if event["status"] == "applied"]
            ended = [event["changed_at"] for event in events if event["status"] == "rejected"]
            if applied and ended:
                days.append(max(0, (datetime.fromisoformat(max(ended)) - datetime.fromisoformat(min(applied))).days))
        elif furthest >= 1:
            interviewed.append(job)
    after = sum(1 for _, furthest in rejected if furthest >= 1)
    return {
        "rejected": len(rejected),
        "before_interview": len(rejected) - after,
        "after_interview": after,
        "median_days_to_rejection": median(days) if days else None,
        "average_fit_score_rejected": average([job["fit_score"] for job, _ in rejected]),
        "average_fit_score_interviewed": average([job["fit_score"] for job in interviewed]),
    }


def average(values: list[int | None]) -> float | None:
    """The mean of the values that aren't None, rounded, or None when none are."""
    present = [value for value in values if value is not None]
    return round(sum(present) / len(present), 1) if present else None
