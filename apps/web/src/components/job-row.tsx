"use client";

import {
  Check,
  ChevronDown,
  ExternalLink,
  Minus,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";

import { analyzeGaps, deleteApplication, updateApplication } from "@/app/actions";
import { EditJob } from "@/components/edit-job";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  APPLICATION_STATUSES,
  GHOST_JOB_DAYS,
  POSSIBLE_FIT_SCORE,
  STATUS_LABELS,
  STRONG_FIT_SCORE,
  type ApplicationStatusRow,
  type FitLabelRow,
  type GapItem,
  type TrackedJob,
} from "@/lib/db";
import { ISO_DAY } from "@/lib/format";
import { useAction } from "@/lib/use-action";
import { cn } from "@/lib/utils";

const PERIODS = { year: "yr", month: "mo", week: "wk", day: "day", hour: "hr" } as const;

const GOOD_TONE = "text-emerald-800 dark:text-emerald-300";
const WEAK_TONE = "text-amber-800 dark:text-amber-300";
const GAP_TONE = "text-rose-800 dark:text-rose-300";
const GAP_SECTIONS = [
  { key: "covered", title: "Covered", Icon: Check, tone: GOOD_TONE, panel: "bg-emerald-500/10" },
  { key: "weak", title: "Weak", Icon: Minus, tone: WEAK_TONE, panel: "bg-amber-500/10" },
  { key: "missing", title: "Missing", Icon: X, tone: GAP_TONE, panel: "bg-rose-500/10" },
] as const;

/** Stack items shown as chips before the rest collapse into "+N". */
const STACK_CHIPS = 4;
/** Strengths or gaps shown before the rest collapse into "+N more". */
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

const CHIP = "inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs text-foreground/80";
const SECTION_LABEL = "text-xs font-medium text-muted-foreground";
const WARNING_CHIP =
  "inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300";

/**
 * One tracked job as a card with its score, facts, fit summary, status and actions. Thumbs up or down rates the fit,
 * and clicking the active one clears it. `onLeftTracker` runs when a save takes the job off the Tracker, saying where
 * it went: to Rated when it's still new, and to Jobs otherwise. `readOnly` shows the job without its actions. A gap
 * analysis made before `resumeUploadedAt` is tagged as made with an older resume.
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
  const [noteOpen, setNoteOpen] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const [mismatchOpen, setMismatchOpen] = useState(false);
  const notesShown = showNotes && (noteOpen || Boolean(job.notes));
  const { openDays, reposted, duplicateOf, rejectionIssue, mismatches } = job.signals;
  const staleResume = currentResumeId !== null && job.fit_score !== null && job.resume_id !== currentResumeId;
  const staleGaps =
    job.gap_analyzed_at !== null &&
    resumeUploadedAt !== null &&
    new Date(job.gap_analyzed_at) < new Date(resumeUploadedAt);
  const closedOn = job.posting.closed_at ? ISO_DAY.format(new Date(job.posting.closed_at)) : null;
  const timeline = job.events.map((event) => ({
    status: event.status,
    label: event.status === "new" ? "Added" : STATUS_LABELS[event.status],
    day: ISO_DAY.format(new Date(event.changed_at)),
  }));
  const addedByUser = job.added_by === "user";
  const ghost = [
    openDays !== null && openDays >= GHOST_JOB_DAYS && `Open ${openDays} days`,
    reposted && "Reposted",
  ].filter((label): label is string => Boolean(label));
  const facts = postingFacts(job.posting, new Set(mismatches.map((mismatch) => mismatch.field)));
  const stack = job.posting.tech_stack;
  const posted = job.posting.posted_at && openDays !== null ? postedAgo(openDays) : null;
  const chips = [
    addedByUser && (
      <span key="chip:added" className={CHIP}>
        Added by you
      </span>
    ),
    closedOn && (
      <span key="chip:closed" className="inline-flex items-center rounded-full bg-destructive/10 px-2 py-0.5 text-xs text-destructive">
        Closed since {closedOn}
      </span>
    ),
    ...facts.map((fact) => (
      <span key={`fact:${fact}`} className={CHIP}>
        {fact}
      </span>
    )),
    ...stack.slice(0, STACK_CHIPS).map((tool) => (
      <span key={`tool:${tool}`} className={CHIP}>
        {tool}
      </span>
    )),
    stack.length > STACK_CHIPS && (
      <span key="chip:more" className="px-1 py-0.5 text-xs text-muted-foreground" title={stack.slice(STACK_CHIPS).join(", ")}>
        +{stack.length - STACK_CHIPS}
      </span>
    ),
    ...ghost.map((label) => (
      <span key={`ghost:${label}`} className={WARNING_CHIP} title="A common sign of a ghost job">
        {label}
      </span>
    )),
    staleResume && (
      <span key="chip:stale" className={WARNING_CHIP}>
        Scored with an older resume
      </span>
    ),
    staleGaps && (
      <span key="chip:staleGaps" className={WARNING_CHIP}>
        Analyzed with an older resume
      </span>
    ),
    rejectionIssue && (
      <button
        key="chip:rejectionIssue"
        type="button"
        className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-xs text-rose-800 dark:bg-rose-950 dark:text-rose-300"
        title={`Possible issue: ${rejectionIssue.pattern}\nThis job asks for: ${rejectionIssue.matched}`}
        aria-expanded={issueOpen}
        onClick={() => setIssueOpen(!issueOpen)}
      >
        <TriangleAlert className="size-3" />
        Matches a rejection issue
      </button>
    ),
    ...mismatches.map((mismatch) => (
      <button
        key={`mismatch:${mismatch.field}`}
        type="button"
        className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300"
        title="This job's requirement doesn't match the answers on the Resume page"
        aria-expanded={mismatchOpen}
        onClick={() => setMismatchOpen(!mismatchOpen)}
      >
        <TriangleAlert className="size-3" />
        {mismatch.label}
      </button>
    )),
    duplicateOf && (
      <span key="chip:duplicate" className={`${WARNING_CHIP} gap-1.5`} title="You track another job with the same company and title">
        Possible duplicate, other copy {duplicateOf}
        {!readOnly && (
          <button
            type="button"
            className="underline underline-offset-2 hover:no-underline disabled:opacity-50"
            onClick={() => save("notDuplicate", "true")}
            disabled={pending}
          >
            Not a duplicate
          </button>
        )}
      </span>
    ),
  ].filter(Boolean);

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

  const rating = !readOnly && (
    <div className="flex gap-0.5">
      {(["good", "bad"] as const satisfies readonly FitLabelRow[]).map((label) => {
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
            aria-label={`Mark ${job.posting.title} as a ${label} fit`}
            className={cn("text-muted-foreground", active && (label === "good" ? "text-emerald-600" : "text-destructive"))}
          >
            <Icon className={cn(active && "fill-current")} />
          </Button>
        );
      })}
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={remove}
        disabled={pending}
        title="Delete from Tracker and Jobs"
        aria-label={`Delete ${job.posting.title} from the Tracker and Jobs`}
        className="text-muted-foreground"
      >
        <Trash2 />
      </Button>
    </div>
  );

  return (
    <li
      className={cn(
        "flex flex-wrap gap-x-4 gap-y-3 rounded-xl border border-l-4 bg-card p-4 text-card-foreground shadow-xs transition-shadow hover:shadow-md",
        fitLook(job.fit_score).accent,
      )}
    >
      <ScoreBadge score={job.fit_score} />
      <div className="min-w-0 flex-1 basis-56">
        {job.posting.url ? (
          <a
            href={job.posting.url}
            target="_blank"
            rel="noreferrer"
            className="group/link inline-flex items-baseline gap-1.5 font-medium hover:underline"
          >
            {tidyCase(job.posting.title)}
            <ExternalLink className="size-3.5 shrink-0 self-center text-muted-foreground group-hover/link:text-foreground" />
          </a>
        ) : (
          <p className="font-medium">{tidyCase(job.posting.title)}</p>
        )}
        <p className="text-sm text-muted-foreground">
          {[tidyCase(job.posting.company), job.posting.location && tidyLocation(tidyCase(job.posting.location)), posted]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {chips.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{chips}</div>}
        {rejectionIssue && issueOpen && (
          <p className="mt-1.5 text-xs text-muted-foreground">
            Possible issue: {rejectionIssue.pattern}. This job asks for: {rejectionIssue.matched}.
          </p>
        )}
        {mismatches.length > 0 && mismatchOpen && (
          <p className="mt-1.5 text-xs text-muted-foreground">
            This job&apos;s requirements don&apos;t match the answers on the Resume page:{" "}
            {mismatches.map((mismatch) => mismatch.label).join(", ")}.
          </p>
        )}
        {job.fit_summary && (
          <p
            className={cn("mt-2 text-[13px] text-muted-foreground", expanded ? "line-clamp-4" : "line-clamp-2")}
            title={job.fit_summary}
          >
            {job.fit_summary}
          </p>
        )}
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
          aria-expanded={expanded}
        >
          {expanded ? "Show less" : "Show more"}
          <ChevronDown className={cn("size-3.5 transition-transform", expanded && "rotate-180")} />
        </button>
        {expanded && (
          <div className="mt-3 space-y-4 border-t pt-3">
            {timeline.length > 0 && (
              <section>
                <p className={SECTION_LABEL}>Timeline</p>
                <ol className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-muted-foreground">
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
              </section>
            )}
            {!job.gap_analysis && (job.strengths.length > 0 || job.gaps.length > 0) && (
              <div className="grid items-start gap-3 sm:grid-cols-2">
                {job.strengths.length > 0 && <FitList title="Strengths" items={job.strengths} good />}
                {job.gaps.length > 0 && <FitList title="Gaps" items={job.gaps} good={false} />}
              </div>
            )}
            {job.gap_analysis && (
              <section>
                <p className={SECTION_LABEL}>Gap analysis</p>
                <div className="mt-1.5 space-y-2">
                  {GAP_SECTIONS.map(({ key, ...look }) => (
                    <GapList key={key} items={job.gap_analysis![key]} {...look} />
                  ))}
                </div>
              </section>
            )}
            {notesShown && (
              <section>
                <p className={SECTION_LABEL}>Notes</p>
                <Textarea
                  className="mt-1.5"
                  defaultValue={job.notes ?? ""}
                  placeholder="Notes, like a recruiter's name"
                  rows={2}
                  autoFocus={!job.notes}
                  onBlur={(event) => {
                    if (event.target.value !== (job.notes ?? "")) save("notes", event.target.value);
                    if (!event.target.value) setNoteOpen(false);
                  }}
                />
              </section>
            )}
            {!readOnly && (
              <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                {showNotes && !notesShown && (
                  <Button variant="outline" size="sm" onClick={() => setNoteOpen(true)}>
                    Add note
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={analyze} disabled={pending}>
                  {pending ? "Analyzing…" : job.gap_analysis ? "Analyze again" : "Analyze gaps"}
                </Button>
                {showNotes && <EditJob id={job.id} />}
                <div className="ml-auto">{rating}</div>
              </div>
            )}
          </div>
        )}
        {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      </div>
      <div className="flex w-full shrink-0 items-center justify-between gap-2 sm:w-auto sm:flex-col sm:items-end sm:justify-start">
        <Select
          key={job.status}
          defaultValue={job.status}
          onValueChange={(value) => save("status", value)}
          disabled={pending || readOnly}
        >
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
        {!expanded && rating}
      </div>
    </li>
  );
}

/**
 * Short labels for the facts read from a posting: pay, clearance, visa sponsorship and experience, leaving out the
 * fields `shownAsWarnings` names.
 */
function postingFacts(posting: TrackedJob["posting"], shownAsWarnings: Set<string>): string[] {
  const facts: string[] = [];
  if (posting.salary_min !== null || posting.salary_max !== null) {
    const money = moneyFormat(posting.salary_currency ?? "USD");
    const low = posting.salary_min ?? posting.salary_max;
    const high = posting.salary_max ?? posting.salary_min;
    const range = low === high ? money.format(low!) : `${money.format(low!)}–${money.format(high!)}`;
    facts.push(posting.salary_period ? `${range}/${PERIODS[posting.salary_period]}` : range);
  }
  if (posting.clearance && !shownAsWarnings.has("clearance")) facts.push(`Clearance: ${posting.clearance}`);
  if (posting.visa_sponsorship && !shownAsWarnings.has("visa_sponsorship")) {
    facts.push(posting.visa_sponsorship === "yes" ? "Sponsors visas" : "No visa sponsorship");
  }
  if (posting.years_experience !== null && !shownAsWarnings.has("years_experience")) facts.push(`${posting.years_experience}+ yrs`);
  return facts;
}

/** One gap analysis group on a tinted panel, folded to its title and count until opened, with one requirement open at a time. */
function GapList({
  title,
  items,
  Icon,
  tone,
  panel,
}: {
  title: string;
  items: GapItem[];
  Icon: LucideIcon;
  tone: string;
  panel: string;
}) {
  const [open, setOpen] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null);
  return (
    <div className={cn("rounded-lg px-3 py-2 text-sm", panel)}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        disabled={items.length === 0}
        aria-expanded={open}
        className={cn("flex w-full items-center gap-2 text-xs font-medium", tone)}
      >
        <Icon className="size-3.5 shrink-0" aria-hidden />
        {title} ({items.length})
        {items.length > 0 && <ChevronDown className={cn("ml-auto size-3.5 transition-transform", open && "rotate-180")} aria-hidden />}
      </button>
      {open && (
        <ul className="mt-2 space-y-1.5 pb-1">
          {items.map((item) => (
            <GapRow
              key={item.requirement}
              item={item}
              tone={tone}
              open={openRow === item.requirement}
              onToggle={() => setOpenRow(openRow === item.requirement ? null : item.requirement)}
            />
          ))}
        </ul>
      )}
    </div>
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

/** Strengths or gaps on a tinted panel, the first PANEL_ITEMS shown until "+N more" opens the rest. */
function FitList({ title, items, good }: { title: string; items: string[]; good: boolean }) {
  const [all, setAll] = useState(false);
  const Icon = good ? Check : Minus;
  const tone = good ? GOOD_TONE : GAP_TONE;
  return (
    <div className={cn("rounded-lg px-3 py-2.5 text-sm", good ? "bg-emerald-500/10" : "bg-rose-500/10")}>
      <p className={cn("text-xs font-medium", tone)}>{title}</p>
      <ul className="mt-1.5 space-y-1">
        {(all ? items : items.slice(0, PANEL_ITEMS)).map((item) => (
          <li key={item} className="flex gap-2">
            <Icon className={cn("mt-0.5 size-3.5 shrink-0", tone)} aria-hidden />
            <span>{item}</span>
          </li>
        ))}
      </ul>
      {items.length > PANEL_ITEMS && (
        <button type="button" onClick={() => setAll(!all)} className="mt-1.5 text-xs text-muted-foreground hover:text-foreground">
          {all ? "Show fewer" : `+${items.length - PANEL_ITEMS} more`}
        </button>
      )}
    </div>
  );
}

/** A location with the US country name dropped from each part and repeated parts removed. */
function tidyLocation(location: string): string {
  return [...new Set(location.split(";").map((part) => shortLocation(part.trim())))].join("; ");
}

/** One requirement on its own card, opening to what the resume shows and how to talk about it. */
function GapRow({ item, tone, open, onToggle }: { item: GapItem; tone: string; open: boolean; onToggle: () => void }) {
  return (
    <li className="rounded-md border bg-card">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-start gap-2 px-3 py-2 text-left font-medium"
      >
        <span className="flex-1">{item.requirement}</span>
        <ChevronDown
          className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
          aria-hidden
        />
      </button>
      {open && (
        <div className="max-w-prose space-y-2.5 px-3 pb-3 text-[13px] text-muted-foreground">
          {item.evidence && (
            <div>
              <p className={cn("text-xs font-medium", tone)}>Resume shows</p>
              <p>{item.evidence}</p>
            </div>
          )}
          <div>
            <p className={cn("text-xs font-medium", tone)}>How to talk about it</p>
            <p>{item.suggestion}</p>
          </div>
        </div>
      )}
    </li>
  );
}
