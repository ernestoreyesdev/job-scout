"use client";

import {
  Briefcase,
  Check,
  ChevronDown,
  Clock,
  Contrast,
  ExternalLink,
  Lightbulb,
  Minus,
  Target,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";

import { analyzeGaps, answerGap, deleteApplication, updateApplication } from "@/app/actions";
import { EditJob } from "@/components/edit-job";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  APPLICATION_STATUSES,
  GHOST_JOB_DAYS,
  POSSIBLE_FIT_SCORE,
  STATUS_LABELS,
  STRONG_FIT_SCORE,
  WORKPLACE_LABELS,
  type ApplicationStatusRow,
  type FitLabelRow,
  MAX_GAP_NOTE_LENGTH,
  type GapAnswer,
  type GapItem,
  type GapLevel,
  type TrackedJob,
} from "@/lib/db";
import { ISO_DAY } from "@/lib/format";
import { recommendations, type GapMark } from "@/lib/recommendations";
import { SOURCE_LABELS } from "@/lib/sources";
import { useAction } from "@/lib/use-action";
import { cn } from "@/lib/utils";

const PERIODS = { year: "yr", month: "mo", week: "wk", day: "day", hour: "hr" } as const;

const GOOD_TONE = "text-emerald-700 dark:text-emerald-300";
const WEAK_TONE = "text-amber-700 dark:text-amber-300";
const GAP_TONE = "text-rose-700 dark:text-rose-300";
const WARNING_TONE = "text-amber-700 dark:text-amber-300";
const GAP_MARKS = {
  missing: { Icon: X, tone: GAP_TONE },
  weak: { Icon: Minus, tone: WEAK_TONE },
  covered: { Icon: Check, tone: GOOD_TONE },
} as const;
const ANSWER_MARKS = {
  has: { Icon: Check, tone: GOOD_TONE, label: "You have it", chip: "You have this" },
  partly: { Icon: Contrast, tone: cn(WEAK_TONE, "[&>path]:fill-current"), label: "You have part of it", chip: "You have part of this" },
  lacks: { Icon: X, tone: "text-muted-foreground", label: "You don't have it", chip: "You don't have this" },
} as const;
const NOTE_PROMPTS = {
  has: { question: "Where did you use it?", example: "e.g. ran the staging cluster on EKS" },
  partly: { question: "Which parts do you have?", example: "e.g. training pipelines, not distributed inference" },
} as const;
const RECOMMENDATION_LEGEND = [
  { ...GAP_MARKS.missing, label: "Missing from your resume" },
  { ...GAP_MARKS.weak, label: "Weak on your resume" },
  ANSWER_MARKS.has,
  ANSWER_MARKS.partly,
  ANSWER_MARKS.lacks,
];

/** Strengths and gaps each shown before the rest collapse into "+N more". */
const PANEL_ITEMS = 3;
/** A posting's age reads in weeks from WEEKS_FROM_DAYS days, and in months from MONTHS_FROM_DAYS. */
const WEEKS_FROM_DAYS = 14;
const MONTHS_FROM_DAYS = 60;
const DAYS_PER_WEEK = 7;
const DAYS_PER_MONTH = 30;
/** Longest all-capitals word kept as a likely acronym. */
const MAX_ACRONYM_LENGTH = 3;
const LONG_CAPITALS = new RegExp(`[A-Z]{${MAX_ACRONYM_LENGTH + 1}}`);
const MONEY_FORMATS = new Map<string, Intl.NumberFormat>();
const SHORT_WORDS = new Set(["NEW", "THE", "AND", "FOR", "OF", "IN", "AT", "TO", "SAN", "LOS", "LAS", "ALL", "ANY"]);
const CONTROLS = "a, button, input, textarea, select, [role='combobox'], [role='option']";

const CHIP = "inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs text-foreground/80";
const FIELD_LABEL = "text-xs text-muted-foreground";

/**
 * One tracked job as a card: its score, title and company line, status and rating. Clicking the card opens Job, Fit,
 * Recommendations and Progress sections, each folded to a summary line until opened. Recommendations ask whether the
 * user has each missing or weak requirement and keep their answers on the job. Thumbs up or down rates the fit, and clicking the
 * active one clears it. `onLeftTracker` runs when a save takes the job off the Tracker, saying where it went: to Rated
 * when it's still new, and to Jobs otherwise. `readOnly` shows the job without its actions. A gap analysis made before
 * `resumeUploadedAt` is tagged as made with an older resume.
 */
export function JobRow({
  job,
  showNotes,
  onLeftTracker,
  currentResumeId,
  resumeUploadedAt = null,
  readOnly = false,
}: {
  job: TrackedJob;
  showNotes: boolean;
  onLeftTracker?: (to: "jobs" | "rated") => void;
  currentResumeId: string | null;
  resumeUploadedAt?: string | null;
  readOnly?: boolean;
}) {
  const { run, pending, error } = useAction();
  const [expanded, setExpanded] = useState(false);
  const { openDays, reposted, duplicateOf, rejectionIssue, mismatches } = job.signals;
  const { posting } = job;
  const staleResume = currentResumeId !== null && job.fit_score !== null && job.resume_id !== currentResumeId;
  const staleGaps =
    job.gap_analyzed_at !== null &&
    resumeUploadedAt !== null &&
    new Date(job.gap_analyzed_at) < new Date(resumeUploadedAt);
  const closedOn = posting.closed_at ? ISO_DAY.format(new Date(posting.closed_at)) : null;
  const timeline = job.events.map((event) => ({
    status: event.status,
    label: event.status === "new" ? "Added" : STATUS_LABELS[event.status],
    day: ISO_DAY.format(new Date(event.changed_at)),
  }));
  const latest = timeline.at(-1);
  const posted = posting.posted_at && openDays !== null ? postedAgo(openDays) : null;
  const ghostDays = openDays !== null && openDays >= GHOST_JOB_DAYS ? openDays : null;
  const salary = salaryLabel(posting);

  const warnings: { label: string; detail: ReactNode; danger?: boolean }[] = [
    ...(closedOn ? [{ label: `Closed since ${closedOn}`, detail: `The posting closed on ${closedOn}.`, danger: true }] : []),
    ...(ghostDays !== null
      ? [{ label: `Open ${ghostDays} days`, detail: `Open ${ghostDays} days, a common sign of a ghost job.` }]
      : []),
    ...(reposted ? [{ label: "Reposted", detail: "Reposted, a common sign of a ghost job." }] : []),
    ...mismatches.map((mismatch) => ({
      label: mismatch.label,
      detail: `${mismatch.label}, which doesn't match the answers on the Resume page.`,
    })),
    ...(rejectionIssue
      ? [
          {
            label: "Matches a rejection issue",
            detail: `Possible issue: ${rejectionIssue.pattern}. This job asks for: ${rejectionIssue.matched}.`,
          },
        ]
      : []),
    ...(duplicateOf
      ? [
          {
            label: "Possible duplicate",
            detail: (
              <>
                You track another job with the same company and title: {duplicateOf}.
                {!readOnly && (
                  <button
                    type="button"
                    className="ml-2 underline underline-offset-2 hover:no-underline disabled:opacity-50"
                    onClick={() => save("notDuplicate", "true")}
                    disabled={pending}
                  >
                    Not a duplicate
                  </button>
                )}
              </>
            ),
          },
        ]
      : []),
  ];

  const facts: { label: string; value: string }[] = [
    { label: "Salary", value: salary ?? "Not stated" },
    { label: "Workplace", value: posting.workplace_type ? WORKPLACE_LABELS[posting.workplace_type] : "Not stated" },
    { label: "Experience", value: posting.years_experience !== null ? `${posting.years_experience}+ years` : "Not stated" },
    {
      label: "Visa sponsorship",
      value: posting.visa_sponsorship === "yes" ? "Sponsors visas" : posting.visa_sponsorship === "no" ? "No sponsorship" : "Not stated",
    },
    ...(posting.clearance ? [{ label: "Clearance", value: posting.clearance }] : []),
    {
      label: "Posted",
      value: posting.posted_at
        ? `${ISO_DAY.format(new Date(posting.posted_at))}${openDays !== null ? `, open ${openDays} ${openDays === 1 ? "day" : "days"}` : ""}`
        : "Not stated",
    },
    { label: "Source", value: sourceLabel(job) },
  ];

  const jobSummary = [
    posting.workplace_type && WORKPLACE_LABELS[posting.workplace_type],
    posting.years_experience !== null && `${posting.years_experience}+ years`,
    salary ?? "no salary stated",
  ]
    .filter(Boolean)
    .join(" · ");

  const analysis = job.gap_analysis;
  const fitSummary = analysis
    ? (["missing", "weak", "covered"] as const)
        .filter((mark) => analysis[mark].length > 0)
        .map((mark) => `${analysis[mark].length} ${mark}`)
        .join(", ")
    : job.strengths.length > 0 || job.gaps.length > 0
      ? `${job.strengths.length} ${job.strengths.length === 1 ? "strength" : "strengths"}, ${job.gaps.length} ${job.gaps.length === 1 ? "gap" : "gaps"}`
      : job.fit_score === null
        ? "Not scored yet"
        : "";
  const advice = analysis ? recommendations(analysis, job.gap_answers) : [];
  const answered = advice.filter((row) => row.answer !== null).length;
  const adviceSummary = [answered > 0 && `${answered} answered`, advice.length > answered && `${advice.length - answered} to answer`]
    .filter(Boolean)
    .join(", ");
  const levels = new Map(advice.map((row) => [row.item.requirement, row.answer?.level]));
  const fitWarnings = [staleResume && "Scored with an older resume", staleGaps && "Analyzed with an older resume"].filter(
    (label): label is string => Boolean(label),
  );

  function save(field: "status" | "notes" | "fitLabel" | "notDuplicate", value: string) {
    const formData = new FormData();
    formData.set(field, value);
    run(() => updateApplication(job.id, formData), "Could not save.", ({ placement }) => {
      if (placement && !placement.in_tracker) onLeftTracker?.(placement.status === "new" ? "rated" : "jobs");
    });
  }

  function analyze() {
    run(() => analyzeGaps(job.id), "Could not analyze this job.");
  }

  function remove() {
    run(() => deleteApplication(job.id), "Could not delete.");
  }

  function toggleFromCard(event: MouseEvent) {
    if (!(event.target as Element).closest(CONTROLS)) setExpanded(!expanded);
  }

  return (
    <li
      className={cn(
        "rounded-xl border border-l-4 bg-card p-4 text-card-foreground shadow-xs transition-shadow hover:shadow-md",
        fitLook(job.fit_score).accent,
      )}
    >
      <div className="flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-3" onClick={toggleFromCard}>
        <ScoreBadge score={job.fit_score} />
        <div className="min-w-0 flex-1 basis-56">
          {posting.url ? (
            <a
              href={posting.url}
              target="_blank"
              rel="noreferrer"
              className="group/link inline-flex items-baseline gap-1.5 font-medium hover:underline"
            >
              {tidyCase(posting.title)}
              <ExternalLink className="size-3.5 shrink-0 self-center text-muted-foreground group-hover/link:text-foreground" />
            </a>
          ) : (
            <p className="font-medium">{tidyCase(posting.title)}</p>
          )}
          <p className="text-sm text-muted-foreground">
            {[tidyCase(posting.company), posting.location && tidyLocation(tidyCase(posting.location)), posted]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <div className="flex w-full shrink-0 items-center justify-between gap-2 sm:w-auto">
          <Select key={job.status} defaultValue={job.status} onValueChange={(value) => save("status", value)} disabled={pending || readOnly}>
            <SelectTrigger size="sm" className="w-32 rounded-full capitalize">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {APPLICATION_STATUSES.map((status) => (
                <SelectItem key={status} value={status} className="capitalize">
                  {status}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="flex gap-0.5">
            {!readOnly &&
              (["good", "bad"] as const satisfies readonly FitLabelRow[]).map((label) => {
                const active = job.fit_label === label;
                const Icon = label === "good" ? ThumbsUp : ThumbsDown;
                return (
                  <Button
                    key={label}
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => save("fitLabel", active ? "" : label)}
                    disabled={pending}
                    aria-pressed={active}
                    title={label === "good" ? "Good fit" : "Bad fit"}
                    aria-label={`Mark ${posting.title} as a ${label} fit`}
                    className={cn("text-muted-foreground", active && (label === "good" ? "text-emerald-600" : "text-destructive"))}
                  >
                    <Icon className={cn(active && "fill-current")} />
                  </Button>
                );
              })}
            {!readOnly && (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={remove}
                disabled={pending}
                title="Delete from Tracker and Jobs"
                aria-label={`Delete ${posting.title} from the Tracker and Jobs`}
                className="text-muted-foreground"
              >
                <Trash2 />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setExpanded(!expanded)}
              aria-expanded={expanded}
              aria-label={`${expanded ? "Hide" : "Show"} details for ${posting.title}`}
              className="text-muted-foreground"
            >
              <ChevronDown className={cn("transition-transform", expanded && "rotate-180")} />
            </Button>
          </div>
        </div>
      </div>
      {expanded && (
        <div className="mt-4 space-y-3 sm:pl-[4.5rem]">
          <JobSection
            Icon={Briefcase}
            title="Job"
            summary={jobSummary}
            note={warnings.length > 0 && <span className={WARNING_TONE}>{warnings.map((warning) => warning.label).join(" · ")}</span>}
          >
            {warnings.length > 0 && (
              <ul className="space-y-2">
                {warnings.map((warning) => (
                  <li
                    key={warning.label}
                    className={cn(
                      "flex gap-2 rounded-lg px-3 py-2 text-sm",
                      warning.danger ? "bg-destructive/10 text-destructive" : cn("bg-amber-500/10", WARNING_TONE),
                    )}
                  >
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span>{warning.detail}</span>
                  </li>
                ))}
              </ul>
            )}
            {posting.summary && (
              <div>
                <p className={FIELD_LABEL}>Summary</p>
                <p className="mt-0.5 text-sm">{posting.summary}</p>
              </div>
            )}
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 min-[420px]:grid-cols-2 md:grid-cols-3">
              {facts.map((fact) => (
                <div key={fact.label}>
                  <dt className={FIELD_LABEL}>{fact.label}</dt>
                  <dd className="text-sm">{fact.value}</dd>
                </div>
              ))}
            </dl>
            {posting.tech_stack.length > 0 && (
              <div>
                <p className={FIELD_LABEL}>Skills in the posting</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {posting.tech_stack.map((tool) => (
                    <span key={tool} className={CHIP}>
                      {tool}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </JobSection>
          <JobSection
            Icon={Target}
            title="Fit"
            summary={fitSummary}
            note={fitWarnings.length > 0 && <span className={WARNING_TONE}>{fitWarnings.join(" · ")}</span>}
            action={
              !readOnly && (
                <Button variant="outline" size="sm" onClick={analyze} disabled={pending}>
                  {pending ? "Analyzing…" : analysis ? "Analyze again" : "Analyze gaps"}
                </Button>
              )
            }
          >
            {job.fit_summary && <p className="text-[13px] text-muted-foreground">{job.fit_summary}</p>}
            {analysis ? (
              <GapItems analysis={analysis} levels={levels} />
            ) : (
              (job.strengths.length > 0 || job.gaps.length > 0) && <FitItems strengths={job.strengths} gaps={job.gaps} />
            )}
          </JobSection>
          {advice.length > 0 && !readOnly && (
            <JobSection Icon={Lightbulb} title="Recommendations" summary={adviceSummary}>
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Legend">
                {RECOMMENDATION_LEGEND.map(({ Icon, tone, label }) => (
                  <li key={label} className="flex items-center gap-1">
                    <Icon className={cn("size-3.5", tone)} aria-hidden />
                    {label}
                  </li>
                ))}
              </ul>
              <ul className="divide-y text-sm">
                {advice.map(({ mark, item, answer }) => (
                  <RecommendationRow key={`${mark}:${item.requirement}`} jobId={job.id} mark={mark} item={item} answer={answer} />
                ))}
              </ul>
            </JobSection>
          )}
          <JobSection
            Icon={Clock}
            title="Progress"
            summary={[latest && `${latest.label} ${latest.day}`, showNotes && (job.notes ? "has notes" : "no notes")]
              .filter(Boolean)
              .join(" · ")}
          >
            {timeline.length > 0 && (
              <ol className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-muted-foreground">
                {timeline.map((step, index) => {
                  const look = index === timeline.length - 1 ? stepLook(step.status) : null;
                  return (
                    <li key={`${step.status}:${step.day}:${index}`} className="flex items-center gap-2">
                      {index > 0 && <span className="h-px w-4 bg-border" aria-hidden />}
                      <span className={cn("size-2 rounded-full", look?.dot ?? "bg-muted-foreground/40")} aria-hidden />
                      <span className={look?.text}>
                        <span className="font-medium">{step.label}</span> {step.day}
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
            {showNotes && (
              <Textarea
                defaultValue={job.notes ?? ""}
                placeholder="Notes, like a recruiter's name"
                aria-label={`Notes for ${posting.title}`}
                rows={2}
                readOnly={readOnly}
                onBlur={(event) => {
                  if (event.target.value !== (job.notes ?? "")) save("notes", event.target.value);
                }}
              />
            )}
          </JobSection>
          {showNotes && !readOnly && (
            <div>
              <EditJob id={job.id} />
            </div>
          )}
        </div>
      )}
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
    </li>
  );
}

/** The fit score in a circle with its label. */
function ScoreBadge({ score }: { score: number | null }) {
  const { badge, label } = fitLook(score);
  return (
    <div className="flex w-14 shrink-0 flex-col items-center gap-1" title={score === null ? undefined : `Fit score ${score} of 100`}>
      <div className={cn("flex size-11 items-center justify-center rounded-full text-sm font-semibold tabular-nums", badge)}>
        {score ?? "–"}
      </div>
      <span className="text-center text-[11px] leading-tight text-muted-foreground">{label}</span>
    </div>
  );
}

/** Colors and label for a fit score: green from STRONG_FIT_SCORE, amber from POSSIBLE_FIT_SCORE, gray below and when unscored. */
function fitLook(score: number | null): { badge: string; accent: string; label: string } {
  if (score === null) return { badge: "bg-muted text-muted-foreground", accent: "border-l-border", label: "Not scored" };
  if (score >= STRONG_FIT_SCORE) {
    return {
      badge: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
      accent: "border-l-emerald-500",
      label: "Strong fit",
    };
  }
  if (score >= POSSIBLE_FIT_SCORE) {
    return {
      badge: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
      accent: "border-l-amber-400",
      label: "Possible fit",
    };
  }
  return { badge: "bg-muted text-muted-foreground", accent: "border-l-muted-foreground/30", label: "Weak fit" };
}

function postedAgo(days: number): string {
  if (days === 0) return "posted today";
  if (days === 1) return "posted yesterday";
  if (days < WEEKS_FROM_DAYS) return `posted ${days} days ago`;
  if (days < MONTHS_FROM_DAYS) return `posted ${Math.floor(days / DAYS_PER_WEEK)} weeks ago`;
  return `posted ${Math.floor(days / DAYS_PER_MONTH)} months ago`;
}

/**
 * Text a source sent in all capitals, in title case. Words of up to MAX_ACRONYM_LENGTH letters stay capitalized as likely
 * acronyms ("US", "NY", "AWS"), except the common words in SHORT_WORDS.
 */
function tidyCase(text: string): string {
  if (text !== text.toUpperCase() || !LONG_CAPITALS.test(text)) return text;
  return text.replace(/[A-Z]+/g, (word) =>
    word.length <= MAX_ACRONYM_LENGTH && !SHORT_WORDS.has(word) ? word : word[0] + word.slice(1).toLowerCase(),
  );
}

/** A location without a trailing country name for the US, which every search is limited to. */
function shortLocation(location: string): string {
  return location.replace(/,\s*(United States( of America)?|USA|US)$/i, "") || location;
}

/** A compact currency format per currency, built once. */
function moneyFormat(currency: string): Intl.NumberFormat {
  let format = MONEY_FORMATS.get(currency);
  if (!format) {
    format = new Intl.NumberFormat("en-US", { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 });
    MONEY_FORMATS.set(currency, format);
  }
  return format;
}

/** Colors for the latest timeline step: red once rejected or closed, green at an offer. */
function stepLook(status: ApplicationStatusRow): { dot: string; text: string } {
  if (status === "rejected" || status === "closed") return { dot: "bg-destructive", text: "text-destructive" };
  if (status === "offer") return { dot: "bg-emerald-500", text: "text-emerald-700 dark:text-emerald-400" };
  return { dot: "bg-foreground", text: "text-foreground" };
}

/** A location with the US country name dropped from each part and repeated parts removed. */
function tidyLocation(location: string): string {
  return [...new Set(location.split(";").map((part) => shortLocation(part.trim())))].join("; ");
}

/** A pay range in the posting's currency, with its period when known; null when the posting states none. */
function salaryLabel(posting: TrackedJob["posting"]): string | null {
  if (posting.salary_min === null && posting.salary_max === null) return null;
  const money = moneyFormat(posting.salary_currency ?? "USD");
  const low = posting.salary_min ?? posting.salary_max!;
  const high = posting.salary_max ?? posting.salary_min!;
  const range = low === high ? money.format(low) : `${money.format(low)}–${money.format(high)}`;
  return posting.salary_period ? `${range}/${PERIODS[posting.salary_period]}` : range;
}

/** One section of an open job card, folded to its title and summary until its header is clicked. */
function JobSection({
  Icon,
  title,
  summary,
  note,
  action,
  children,
}: {
  Icon: LucideIcon;
  title: string;
  summary: string;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="rounded-xl border bg-muted/30">
      <div
        className="flex cursor-pointer items-center gap-3 px-4 py-3"
        onClick={(event) => !(event.target as Element).closest(CONTROLS) && setOpen(!open)}
      >
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-left"
        >
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="text-sm font-semibold">{title}</span>
          {summary && <span className="text-sm text-muted-foreground">· {summary}</span>}
          {note && <span className="text-sm">{note}</span>}
        </button>
        {action}
        <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
      </div>
      {open && <div className="space-y-4 px-4 pb-4">{children}</div>}
    </section>
  );
}

/** Strengths and gaps in one list, the first PANEL_ITEMS of each shown until "+N more" opens the rest. */
function FitItems({ strengths, gaps }: { strengths: string[]; gaps: string[] }) {
  const [all, setAll] = useState(false);
  const shownStrengths = all ? strengths : strengths.slice(0, PANEL_ITEMS);
  const shownGaps = all ? gaps : gaps.slice(0, PANEL_ITEMS);
  const hidden = strengths.length + gaps.length - shownStrengths.length - shownGaps.length;
  return (
    <div className="text-sm">
      <ul className="space-y-1.5">
        {shownStrengths.map((item) => (
          <li key={`strength:${item}`} className="flex gap-2">
            <Check className={cn("mt-0.5 size-4 shrink-0", GOOD_TONE)} aria-label="Strength" />
            <span>{item}</span>
          </li>
        ))}
        {shownGaps.map((item) => (
          <li key={`gap:${item}`} className="flex gap-2">
            <Minus className={cn("mt-0.5 size-4 shrink-0", GAP_TONE)} aria-label="Gap" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
      {(hidden > 0 || all) && strengths.length + gaps.length > 2 * PANEL_ITEMS && (
        <button type="button" onClick={() => setAll(!all)} className="mt-2 pl-6 text-xs text-muted-foreground hover:text-foreground">
          {all ? "Show fewer" : `+${hidden} more`}
        </button>
      )}
    </div>
  );
}

/**
 * A gap analysis as one list: missing requirements first, then weak, then covered, with covered ones folded into
 * "+N more covered". Each opens to what the resume shows and how to talk about it, one at a time.
 */
function GapItems({
  analysis,
  levels,
}: {
  analysis: NonNullable<TrackedJob["gap_analysis"]>;
  levels: Map<string, GapLevel | undefined>;
}) {
  const [allCovered, setAllCovered] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const rows = (["missing", "weak", "covered"] as const).flatMap((mark) =>
    (mark === "covered" && !allCovered ? [] : analysis[mark]).map((item) => ({ mark, item })),
  );
  return (
    <div className="text-sm">
      <ul className="divide-y border-y">
        {rows.map(({ mark, item }) => {
          const key = `${mark}:${item.requirement}`;
          return (
            <GapItemRow
              key={key}
              item={item}
              mark={mark}
              level={levels.get(item.requirement)}
              open={openRow === key}
              onToggle={() => setOpenRow(openRow === key ? null : key)}
            />
          );
        })}
      </ul>
      {analysis.covered.length > 0 && (
        <button type="button" onClick={() => setAllCovered(!allCovered)} className="mt-2 pl-6 text-xs text-muted-foreground hover:text-foreground">
          {allCovered ? "Hide covered" : `+${analysis.covered.length} covered`}
        </button>
      )}
    </div>
  );
}

/** One requirement with its mark, opening to what the resume shows; a chip says when the user has part or none of it, and none dims it. */
function GapItemRow({
  item,
  mark,
  level,
  open,
  onToggle,
}: {
  item: GapItem;
  mark: keyof typeof GAP_MARKS;
  level: GapLevel | undefined;
  open: boolean;
  onToggle: () => void;
}) {
  const { Icon, tone } = GAP_MARKS[mark];
  return (
    <li className={cn(level === "lacks" && "opacity-60")}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-start gap-2 py-2 text-left">
        <Icon className={cn("mt-0.5 size-4 shrink-0", tone)} aria-label={mark} />
        <span className="flex-1 font-medium">{item.requirement}</span>
        {level === "lacks" && <span className={CHIP}>you don&apos;t have this</span>}
        {level === "partly" && <span className={CHIP}>you have part of this</span>}
        <ChevronDown className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && (
        <div className="max-w-prose pb-3 pl-6 text-[13px] text-muted-foreground">
          <p className={cn("text-xs font-medium", tone)}>Resume shows</p>
          <p>{item.evidence || "Nothing about it."}</p>
        </div>
      )}
    </li>
  );
}

/** Where a job came from: added by the user, its board, or the board a Hacker News role links to and where it was found. */
function sourceLabel(job: TrackedJob): string {
  if (job.added_by === "user") return "Added by you";
  const found = SOURCE_LABELS[job.posting.source] ?? job.posting.source;
  const linked = job.posting.linked_source;
  return linked ? `${SOURCE_LABELS[linked] ?? linked}, found on ${found}` : found;
}

/**
 * One missing or weak requirement with how to talk about it and the user's answer. Unanswered, or after Change, it asks
 * whether they have it; "I have this" and "Partly" take an optional note before saving.
 */
function RecommendationRow({ jobId, mark, item, answer }: { jobId: string; mark: GapMark; item: GapItem; answer: GapAnswer | null }) {
  const { run, pending, error } = useAction();
  const [editing, setEditing] = useState(false);
  const [noteFor, setNoteFor] = useState<keyof typeof NOTE_PROMPTS | null>(null);
  const [note, setNote] = useState(answer?.note ?? "");
  const { Icon, tone } = answer ? ANSWER_MARKS[answer.level] : GAP_MARKS[mark];
  const label = answer ? ANSWER_MARKS[answer.level].label : mark;
  const asking = answer === null || editing;

  function save(level: GapLevel) {
    run(() => answerGap(jobId, item.requirement, level, level === "lacks" ? "" : note), "Could not save your answer.", (result) => {
      if (result.ok) {
        setEditing(false);
        setNoteFor(null);
      }
    });
  }

  return (
    <li className={cn("py-2.5", answer?.level === "lacks" && !editing && "opacity-60")}>
      <div className="flex gap-2">
        <Icon className={cn("mt-0.5 size-4 shrink-0", tone)} aria-label={label} />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{item.requirement}</p>
          <p className="text-[13px] text-muted-foreground">{item.suggestion}</p>
          {!asking && (
            <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px]">
              <span className={CHIP}>{ANSWER_MARKS[answer.level].chip}</span>
              {answer.note && <span className="text-muted-foreground">{answer.note}</span>}
              <button type="button" onClick={() => setEditing(true)} className="text-xs text-muted-foreground underline hover:text-foreground">
                Change
              </button>
            </p>
          )}
          {asking && (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button variant={noteFor === "has" ? "default" : "outline"} size="sm" disabled={pending} onClick={() => setNoteFor("has")}>
                I have this
              </Button>
              <Button variant={noteFor === "partly" ? "default" : "outline"} size="sm" disabled={pending} onClick={() => setNoteFor("partly")}>
                Partly
              </Button>
              <Button variant="outline" size="sm" disabled={pending} onClick={() => save("lacks")}>
                I don&apos;t
              </Button>
              {editing && (
                <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
              )}
            </div>
          )}
          {asking && noteFor && (
            <form
              className="mt-2 flex flex-col gap-2 rounded-lg border border-sky-500/30 bg-sky-500/5 p-2.5 sm:flex-row sm:items-center"
              onSubmit={(event) => {
                event.preventDefault();
                save(noteFor);
              }}
            >
              <label htmlFor={`note-${jobId}-${item.requirement}`} className="text-[13px] text-sky-700 dark:text-sky-300">
                {NOTE_PROMPTS[noteFor].question} <span className="text-muted-foreground">(optional)</span>
              </label>
              <Input
                id={`note-${jobId}-${item.requirement}`}
                value={note}
                maxLength={MAX_GAP_NOTE_LENGTH}
                onChange={(event) => setNote(event.target.value)}
                placeholder={NOTE_PROMPTS[noteFor].example}
                className="h-8 flex-1"
              />
              <Button type="submit" size="sm" disabled={pending}>
                {pending ? "Saving…" : "Save"}
              </Button>
            </form>
          )}
          {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
        </div>
      </div>
    </li>
  );
}
