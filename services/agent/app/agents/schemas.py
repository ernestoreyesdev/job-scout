from datetime import date
from typing import Literal

from pydantic import BaseModel, Field, computed_field, field_validator, model_validator

from app.constants import POSSIBLE_FIT_SCORE, STRONG_FIT_SCORE, TOKEN_PRICES, WEB_SEARCH_PRICE
from app.sources.base import WorkplaceType

DEFAULT_JOBS_PER_SEARCH = 10
MAX_JOBS_PER_SEARCH = 25
# Longest company name or location a search takes.
MAX_FIELD_LENGTH = 100
MIN_SCORES = (POSSIBLE_FIT_SCORE, STRONG_FIT_SCORE)
PostedWithinDays = Literal[1, 3, 7, 14, 30]
MAX_COMPANY_IMPORT = 100
MAX_TECH_STACK = 15
MIN_API_KEY_LENGTH = 20
MAX_URL_LENGTH = 2000
MAX_TITLE_LENGTH = 300
MAX_COMPANY_LENGTH = 200
MAX_DESCRIPTION_LENGTH = 50_000
# Base64 length of the largest job PDF the web app sends, 1 MB.
MAX_JOB_PDF_LENGTH = 1_400_000
MAX_LESSON_LENGTH = 200


class JobDetails(BaseModel):
    """Facts the posting states outright; null (or empty) for anything it doesn't say."""

    salary_min: float | None = Field(description="Lowest base pay stated, as a plain number: '$150K' is 150000.")
    salary_max: float | None = Field(description="Highest base pay stated; equal to salary_min for a single figure.")
    salary_currency: str | None = Field(description="ISO code of the pay, e.g. 'USD'; a bare '$' is USD.")
    salary_period: Literal["year", "month", "week", "day", "hour"] | None = Field(description="What the pay is per.")
    clearance: str | None = Field(
        description=(
            "Only the level of security clearance the job requires or prefers: 'Secret', 'Top Secret', 'TS/SCI', "
            "'Public Trust'; the lowest one when several are named; 'Required' when one is required with no level "
            "named. Null when not mentioned or not needed."
        )
    )
    visa_sponsorship: Literal["yes", "no"] | None = Field(
        description="'yes' if it sponsors visas; 'no' if it won't or requires existing work authorization or citizenship."
    )
    years_experience: int | None = Field(
        description="Minimum years of professional experience required: '5-7' and '5+' are 5; fractions round down."
    )
    tech_stack: list[str] = Field(
        description=(
            "Languages, frameworks, databases, clouds and major tools the team uses or the job requires, most important "
            f"first, at most {MAX_TECH_STACK}. Leave out tools named only as examples, nice-to-haves or company background."
        )
    )
    workplace_type: WorkplaceType | None = Field(description="onsite, hybrid or remote when the posting says so.")
    summary: str | None = Field(
        description=(
            "Two to four complete sentences on what this role does, its team or product and its stack, using only the "
            "posting's own facts and nothing about the resume. Null when the posting says too little."
        )
    )


class FitScore(BaseModel):
    score: int = Field(ge=0, le=100, description="0-100 fit of the resume for this job.")
    summary: str = Field(description="Two or three sentences explaining the score.")
    strengths: list[str] = Field(description="Resume evidence that matches the job's requirements.")
    gaps: list[str] = Field(description="Job requirements the resume does not show.")
    details: JobDetails = Field(description="Facts from the job posting itself, independent of the resume.")


class SearchRule(BaseModel):
    """
    What a search looks for. Without a company it covers every company in the
    directory. With web_lookup, a company no board spelling matches is looked
    up with a web search. Exclude drops jobs whose title has any of its words;
    posted_within_days keeps jobs posted in that many days (undated ones pass).
    Without score, the newest matches are added unscored; with it, min_score
    drops scored jobs below it.
    """

    keywords: list[str] = Field(min_length=1)
    company: str | None = Field(default=None, max_length=MAX_FIELD_LENGTH)
    workplace_types: list[WorkplaceType] = []
    location: str | None = Field(default=None, max_length=MAX_FIELD_LENGTH)
    limit: int = Field(default=DEFAULT_JOBS_PER_SEARCH, ge=1, le=MAX_JOBS_PER_SEARCH)
    web_lookup: bool = False
    exclude: list[str] = []
    posted_within_days: PostedWithinDays | None = None
    score: bool = True
    min_score: int | None = None

    @field_validator("keywords")
    @classmethod
    def keywords_not_blank(cls, keywords: list[str]) -> list[str]:
        cleaned = [keyword.strip() for keyword in keywords if keyword.strip()]
        if not cleaned:
            raise ValueError("Enter at least one keyword.")
        return cleaned

    @field_validator("exclude")
    @classmethod
    def drop_blank_exclusions(cls, exclude: list[str]) -> list[str]:
        return [word.strip() for word in exclude if word.strip()]

    @field_validator("company", "location")
    @classmethod
    def blank_is_none(cls, value: str | None) -> str | None:
        return value.strip() or None if value else None

    @field_validator("min_score")
    @classmethod
    def a_score_cut(cls, min_score: int | None) -> int | None:
        if min_score is not None and min_score not in MIN_SCORES:
            raise ValueError(f"min_score must be one of {MIN_SCORES}.")
        return min_score


class AnthropicKeyRequest(BaseModel):
    api_key: str = Field(min_length=MIN_API_KEY_LENGTH)


class Usage(BaseModel):
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_creation_input_tokens: int = 0
    web_search_requests: int = 0

    def add(self, usage: object) -> None:
        self.input_tokens += getattr(usage, "input_tokens", 0) or 0
        self.output_tokens += getattr(usage, "output_tokens", 0) or 0
        self.cache_read_input_tokens += getattr(usage, "cache_read_input_tokens", 0) or 0
        self.cache_creation_input_tokens += getattr(usage, "cache_creation_input_tokens", 0) or 0
        self.web_search_requests += getattr(getattr(usage, "server_tool_use", None), "web_search_requests", 0) or 0

    @computed_field
    @property
    def cost(self) -> float:
        """Dollars for these tokens and web searches at the prices in app.constants."""
        tokens = sum(getattr(self, kind) * price for kind, price in TOKEN_PRICES.items()) / 1_000_000
        return tokens + self.web_search_requests * WEB_SEARCH_PRICE


class CompanyName(BaseModel):
    board: str = Field(description="The board value exactly as given, e.g. 'workday/cvshealth.wd1/cvs_health_careers'.")
    name: str = Field(description="The employer's name as people write it.")
    kind: Literal["employer", "staffing", "aggregator"] = Field(
        description=(
            "employer: hires people onto its own payroll to do its work, including consulting, IT services and "
            "agency firms whose own employees serve clients. staffing: recruits people to fill jobs at other "
            "companies (recruitment, contract staffing, talent placement). aggregator: reposts other companies' jobs."
        )
    )


class CompanyNames(BaseModel):
    companies: list[CompanyName]


class Shortlist(BaseModel):
    ids: list[int] = Field(description="Numbers of the best-fitting jobs, best first.")


class CompanyImport(BaseModel):
    """Companies to add to the directory, each a careers page URL or a company name."""

    entries: list[str] = Field(min_length=1, max_length=MAX_COMPANY_IMPORT)


class HiringJob(BaseModel):
    post: int = Field(description="Number of the post the role comes from.")
    company: str = Field(description="The hiring company's name as people write it.")
    title: str = Field(description="One role's job title, e.g. 'Senior Backend Engineer'.")
    location: str | None = Field(description="Where the role is based, as the post states it, e.g. 'Remote (US)' or 'NYC'.")
    workplace_type: WorkplaceType | None = Field(description="onsite, hybrid or remote when the post says; otherwise null.")
    link: str | None = Field(description="This role's own job page URL exactly as the post writes it, else null.")
    lines: list[int] = Field(
        description="Line numbers of the post's lines about the company in general and about this role; never lines about its other roles."
    )


class HiringJobs(BaseModel):
    jobs: list[HiringJob]


class GapItem(BaseModel):
    requirement: str = Field(description="One requirement from the job posting, in a few words.")
    evidence: str = Field(description="What the resume shows for it, quoted or closely paraphrased; empty when nothing.")
    suggestion: str = Field(
        description=(
            "How to talk about it in an application or interview using only what the resume shows; for a missing "
            "requirement, how to address it honestly. Never claim experience the resume doesn't state."
        )
    )
    skill: str | None = Field(
        default=None, description="Exactly one of the candidate's listed skills this requirement asks for; null when none does."
    )


class GapAnalysis(BaseModel):
    covered: list[GapItem] = Field(description="Requirements the resume clearly meets.")
    weak: list[GapItem] = Field(description="Requirements the resume only partly or indirectly shows.")
    missing: list[GapItem] = Field(description="Requirements the resume doesn't show at all.")


class RelatedTitles(BaseModel):
    titles: list[str] = Field(description="Core job titles employers use for these roles, without seniority words.")


class RunStopped(Exception):
    """The user stopped the run; raised at its next progress update."""


class RunError(Exception):
    """A run failure whose message is written for the user."""


class OutsideJob(BaseModel):
    """
    A job the user applied to outside the app: its link or a PDF of its
    description (base64), the status it has reached and when they applied. The
    title, company and description are used when the app can't read the link;
    with a PDF, a missing title or company is read from it. `add_anyway` adds it
    even when it may duplicate a job on Jobs.
    """

    url: str | None = Field(default=None, min_length=8, max_length=MAX_URL_LENGTH, pattern=r"^https?://")
    pdf: str | None = Field(default=None, max_length=MAX_JOB_PDF_LENGTH)
    status: Literal["applied", "interviewing", "offer", "rejected"] = "applied"
    applied_on: date | None = None
    title: str | None = Field(default=None, max_length=MAX_TITLE_LENGTH)
    company: str | None = Field(default=None, max_length=MAX_COMPANY_LENGTH)
    description: str | None = Field(default=None, max_length=MAX_DESCRIPTION_LENGTH)
    add_anyway: bool = False

    @model_validator(mode="after")
    def link_or_pdf(self) -> "OutsideJob":
        if not self.url and not self.pdf:
            raise ValueError("Give the job's link or a PDF of its description.")
        return self


RescoreScope = Literal["tracker", "jobs"]


class RescoreRequest(BaseModel):
    """Which page's jobs a rescore scores: the Tracker's or the ones on Jobs, or only the job `application_id` names."""

    scope: RescoreScope
    application_id: str | None = None


class LearnedLesson(BaseModel):
    text: str = Field(max_length=MAX_LESSON_LENGTH, description="One short preference in plain words, such as 'Prefers remote roles'.")
    evidence: int = Field(ge=1, description="How many of the listed jobs support it.")
    restates: int | None = Field(description="Number of the current lesson this restates or confirms; null for a new one.")


class LessonUpdate(BaseModel):
    lessons: list[LearnedLesson] = Field(description="Every preference the jobs support, current ones included.")
    contradicted: list[int] = Field(description="Numbers of current lessons the jobs now go against.")


class JobHeading(BaseModel):
    title: str | None = Field(description="The job's title as the text states it, e.g. 'Senior Backend Engineer'; null when not stated.")
    company: str | None = Field(description="The hiring company's name as the text states it; null when not stated.")


class RejectionSignals(BaseModel):
    tools: list[str] = Field(description="Tools or skills the issue names that a posting's tech stack can list, such as 'Kubernetes'.")
    min_years: int | None = Field(description="Years of experience asked for at or above which a posting fits the issue; null when it isn't about years.")
    title_words: list[str] = Field(description="Words in a job title that point to the issue, such as 'Staff'.")


class RejectionPattern(BaseModel):
    pattern: str = Field(description="One fit theme shared by several rejected jobs, in no more than 10 words, without listing examples.")
    jobs: list[int] = Field(description="Numbers of the listed rejected jobs that show it.")
    suggestion: str = Field(description="One concrete change to the resume or to which jobs to apply to, in one short sentence.")
    keeps: int | None = Field(description="Number of the current issue this keeps; null for a new one.")
    signals: RejectionSignals = Field(description="What in a new posting shows this issue; all empty when nothing can.")


class RejectionPatterns(BaseModel):
    patterns: list[RejectionPattern] = Field(description="Every theme with enough rejected jobs behind it; empty when none.")


class CompanyNameRequest(BaseModel):
    name: str = Field(min_length=1, max_length=MAX_FIELD_LENGTH)


class SkillAnswer(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    has: bool
    detail: str | None = Field(default=None, max_length=300)


class ResumeLine(BaseModel):
    line: str = Field(
        description=(
            "One resume bullet showing the skill, in the resume's own voice and tense, using only what the resume and the "
            "candidate's note state. No more than 30 words."
        )
    )
