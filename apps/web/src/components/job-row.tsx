"use client";

import { ChevronDown, ExternalLink, ThumbsDown, ThumbsUp, Trash2 } from "lucide-react";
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
  STRONG_FIT_SCORE,
  type FitLabelRow,
  type GapItem,
  type TrackedJob,
} from "@/lib/db";
import { ISO_DAY } from "@/lib/format";
import { useAction } from "@/lib/use-action";
import { cn } from "@/lib/utils";

const PERIODS = { year: "yr", month: "mo", week: "wk", day: "day", hour: "hr" } as const;

const GAP_SECTIONS = [
  ["covered", "Covered"],
  ["weak", "Weak"],
  ["missing", "Missing"],
] as const;

/** Stack items shown as chips before the rest collapse into "+N". */
const STACK_CHIPS = 4;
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
const WARNING_CHIP =
  "inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300";

/**
 * One tracked job as a card with its score, facts, fit summary, status and actions. Thumbs up or down rates the fit,
 * and clicking the active one clears it. `onLeftTracker` runs when a save takes the job off the Tracker, saying where
 * it went: to Rated when it's still new, and to Jobs otherwise. `readOnly` shows the job without its actions.
 */
export function JobRow({
  job,
  showNotes,
  onLeftTracker,
  currentResumeId,
  readOnly = false,
}: {
  job: TrackedJob;
  showNotes: boolean;
  onLeftTracker?: (to: "jobs" | "rated") => void;
  currentResumeId: string | null;
  readOnly?: boolean;
}) {
  const { run, pending, error } = useAction();
  const [expanded, setExpanded] = useState(false);
  const { openDays, reposted, duplicateOf } = job.signals;
  const staleResume = currentResumeId !== null && job.fit_score !== null && job.resume_id !== currentResumeId;
  const closedOn = job.posting.closed_at ? ISO_DAY.format(new Date(job.posting.closed_at)) : null;
  const timeline = job.events.map(
    (event) => `${event.status === "new" ? "added" : event.status} ${ISO_DAY.format(new Date(event.changed_at))}`,
  );
  const addedByUser = job.added_by === "user";
  const ghost = [
    openDays !== null && openDays >= GHOST_JOB_DAYS && `Open ${openDays} days`,
    reposted && "Reposted",
  ].filter((label): label is string => Boolean(label));
  const facts = postingFacts(job.posting);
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
          {[tidyCase(job.posting.company), job.posting.location && shortLocation(tidyCase(job.posting.location)), posted]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {chips.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{chips}</div>}
        {job.fit_summary && (
          <p className={cn("mt-2 text-sm text-muted-foreground", !expanded && "line-clamp-2")}>{job.fit_summary}</p>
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
          <div className="mt-3 space-y-3 border-t pt-3">
            {showNotes && (
              <Textarea
                defaultValue={job.notes ?? ""}
                placeholder="Notes, like a recruiter's name"
                rows={2}
                onBlur={(event) => {
                  if (event.target.value !== (job.notes ?? "")) save("notes", event.target.value);
                }}
              />
            )}
            {timeline.length > 0 && <p className="text-xs text-muted-foreground">{timeline.join(" · ")}</p>}
            {(job.strengths.length > 0 || job.gaps.length > 0) && (
              <div className="grid gap-3 text-sm sm:grid-cols-2">
                {(
                  [
                    ["Strengths", job.strengths],
                    ["Gaps", job.gaps],
                  ] as const
                ).map(([title, items]) => (
                  <div key={title}>
                    <p className="font-medium">{title}</p>
                    <ul className="mt-1 list-disc space-y-1 pl-4 text-muted-foreground">
                      {items.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
            {job.gap_analysis && (
              <div className="grid gap-3 text-sm sm:grid-cols-3">
                {GAP_SECTIONS.map(([key, title]) => (
                  <GapList key={key} title={title} items={job.gap_analysis![key]} />
                ))}
              </div>
            )}
            {!readOnly && (!job.gap_analysis || showNotes) && (
              <div className="flex flex-wrap gap-2">
                {!job.gap_analysis && (
                  <Button variant="outline" size="sm" onClick={analyze} disabled={pending}>
                    {pending ? "Analyzing…" : "Analyze gaps"}
                  </Button>
                )}
                {showNotes && <EditJob id={job.id} />}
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
        {!readOnly && (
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
        )}
      </div>
    </li>
  );
}

/** Short labels for the facts read from a posting: pay, clearance, visa sponsorship and experience. */
function postingFacts(posting: TrackedJob["posting"]): string[] {
  const facts: string[] = [];
  if (posting.salary_min !== null || posting.salary_max !== null) {
    const money = moneyFormat(posting.salary_currency ?? "USD");
    const low = posting.salary_min ?? posting.salary_max;
    const high = posting.salary_max ?? posting.salary_min;
    const range = low === high ? money.format(low!) : `${money.format(low!)}–${money.format(high!)}`;
    facts.push(posting.salary_period ? `${range}/${PERIODS[posting.salary_period]}` : range);
  }
  if (posting.clearance) facts.push(`Clearance: ${posting.clearance}`);
  if (posting.visa_sponsorship) facts.push(posting.visa_sponsorship === "yes" ? "Sponsors visas" : "No visa sponsorship");
  if (posting.years_experience !== null) facts.push(`${posting.years_experience}+ yrs`);
  return facts;
}

/** One gap analysis column: each requirement, what the resume shows for it, and how to talk about it. */
function GapList({ title, items }: { title: string; items: GapItem[] }) {
  return (
    <div>
      <p className="font-medium">
        {title} ({items.length})
      </p>
      <ul className="mt-1 space-y-2">
        {items.map((item) => (
          <li key={item.requirement}>
            <p>{item.requirement}</p>
            {item.evidence && <p className="text-xs text-muted-foreground">Resume: {item.evidence}</p>}
            <p className="text-xs text-muted-foreground">{item.suggestion}</p>
          </li>
        ))}
      </ul>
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
