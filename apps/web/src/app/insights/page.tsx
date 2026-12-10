import { ChartColumn, CircleX, Compass, Ghost, Lightbulb, Send, Target, ThumbsUp, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";

import { AccuracyBars, AccuracyTable } from "@/components/accuracy-table";
import { CollapsiblePair } from "@/components/collapsible-pair";
import { Lessons } from "@/components/lessons";
import { RejectionPatterns } from "@/components/rejection-patterns";
import { SectionCard } from "@/components/section-card";
import { StatTile } from "@/components/stat-tile";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageReady } from "@/components/web-vitals";
import { FUNNEL_STAGES, GHOST_JOB_DAYS, STATUS_LABELS } from "@/lib/db";
import { PERCENT } from "@/lib/format";
import {
  FIT_BANDS,
  MIN_LABELED,
  POSTING_AGE_BANDS,
  accuracyByCut,
  fitBand,
  funnel,
  inBandOrder,
  postingAgeBand,
  rejectionStats,
  statsBySource,
  waitingForAnswer,
  type FunnelJob,
  type FunnelRow,
  type RejectionStats,
  type SourceStats,
} from "@/lib/insights";
import { getSignedInSource } from "@/lib/repository";
import { TONES } from "@/lib/tones";
import { cn } from "@/lib/utils";

const SOURCE_LABELS: Record<string, string> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  smartrecruiters: "SmartRecruiters",
  workable: "Workable",
  recruitee: "Recruitee",
  workday: "Workday",
  personio: "Personio",
  bamboohr: "BambooHR",
  icims: "iCIMS",
  jobvite: "Jobvite",
  gem: "Gem",
  rippling: "Rippling",
  pinpoint: "Pinpoint",
  teamtailor: "Teamtailor",
  polymer: "Polymer",
  oracle: "Oracle",
  hackernews: "Hacker News",
  manual: "Entered by hand",
};

const ADDED_BY_LABELS: Record<FunnelJob["addedBy"], string> = { search: "Found by search", user: "Added by you" };

export const metadata: Metadata = { title: "Insights" };

export default function InsightsPage() {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Insights</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        How well the scores match your own judgment, how your applications are going and where your jobs come from.
      </p>
      <Suspense fallback={<div className="mt-8 h-40 animate-pulse rounded-xl border bg-card" />}>
        <InsightsData />
      </Suspense>
    </main>
  );
}

async function InsightsData() {
  const { repository } = await getSignedInSource();
  const [jobs, funnelJobs, aging, lessons, patterns] = await Promise.all([
    repository.listScoredJobs(),
    repository.listFunnelJobs(),
    repository.countAgingJobs(),
    repository.listLessons(),
    repository.getRejectionPatterns(),
  ]);
  const [overall] = funnel(funnelJobs);
  const marked = jobs.filter((job) => job.fit_label !== null);
  const good = marked.filter((job) => job.fit_label === "good").length;
  const sources = statsBySource(jobs);
  const rejections = rejectionStats(funnelJobs);
  const waiting = waitingForAnswer(funnelJobs);

  return (
    <div className="mt-8 space-y-6">
      <PageReady />
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Jobs scored" value={jobs.length} icon={Target} tone="blue" />
        <StatTile
          label="Marked good or bad"
          value={marked.length}
          note={`${good} good, ${marked.length - good} bad`}
          icon={ThumbsUp}
          tone="violet"
        />
        <StatTile label="Applied" value={overall?.reached.applied ?? 0} icon={Send} tone="teal" />
        <ResponseTile rate={overall?.responseRate ?? null} />
      </dl>

      <SectionCard
        collapsible
        icon={<ChartColumn />}
        tone="blue"
        title="Scoring accuracy"
        description="From the jobs you marked with thumbs up or down. Precision is how often a job at or above the cut is one you marked good; recall is how many of your good jobs reached it."
      >
        {marked.length < MIN_LABELED && (
          <p className="mb-3 rounded-lg bg-muted/50 px-3 py-2 text-sm">
            Mark {MIN_LABELED - marked.length} more {MIN_LABELED - marked.length === 1 ? "job" : "jobs"}, good and bad,
            before these numbers mean much.
          </p>
        )}
        <AccuracyBars rows={accuracyByCut(jobs)} />
        <Counts>
          <AccuracyTable rows={accuracyByCut(jobs)} />
        </Counts>
        <p className="mt-3 text-xs text-muted-foreground">
          You can only mark jobs a search kept, and searches drop the lower-scored ones, so recall here counts good jobs
          among those you saw, not every good job that exists.
        </p>
      </SectionCard>

      <SectionCard
        collapsible
        icon={<Lightbulb />}
        tone="violet"
        title="What Job Scout has learned"
        description="Scoring weighs these preferences, learned from your ratings and applications. Ones you write count as firm rules."
      >
        <Lessons lessons={lessons} />
      </SectionCard>

      <SectionCard
        collapsible
        icon={<Send />}
        tone="teal"
        title="Applications"
        description="How far your applications got, from the status history on Jobs. A job counts for every stage up to the furthest it reached."
      >
        {overall ? (
          <>
            <FunnelTiles row={overall} />
            <FunnelRows title="By how it was added" rows={funnel(funnelJobs, (job) => ADDED_BY_LABELS[job.addedBy])} />
            <FunnelRows title="By source" rows={funnel(funnelJobs, (job) => SOURCE_LABELS[job.source] ?? job.source)} />
            <FunnelRows title="By fit score" rows={inBandOrder(funnel(funnelJobs, fitBand), FIT_BANDS)} />
            <FunnelRows
              title="By posting age when applied"
              rows={inBandOrder(funnel(funnelJobs, postingAgeBand), POSTING_AGE_BANDS)}
            />
            {waiting.waiting > 0 && (
              <p className="mt-5 text-sm text-muted-foreground">
                {waiting.recent} of the {waiting.waiting} applications with no answer were sent less than 2 weeks ago.
              </p>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">No applications yet. Set a job to applied on the Tracker or Jobs.</p>
        )}
      </SectionCard>

      <CollapsiblePair
        cards={[
          {
            icon: <CircleX />,
            tone: "rose",
            title: "Rejected applications",
            children: rejections.rejected ? (
              <RejectionNumbers stats={rejections} />
            ) : (
              <p className="text-sm text-muted-foreground">No rejected applications yet.</p>
            ),
          },
          {
            icon: <Ghost />,
            title: "Possible ghost jobs",
            children: (
              <dl>
                <Figure value={aging} note={`Listed ${GHOST_JOB_DAYS}+ days or reposted, flagged on the Tracker and Jobs`} />
              </dl>
            ),
          },
        ]}
      />

      <SectionCard
        collapsible
        icon={<TriangleAlert />}
        tone="amber"
        title="Why applications may be failing"
        description="Issues shared by several rejected applications, what to try for each, and the roles they affected. Inferred from the postings and your resume."
      >
        <RejectionPatterns found={patterns} rejected={rejections.rejected} />
      </SectionCard>

      <SectionCard
        collapsible
        icon={<Compass />}
        tone="teal"
        title="Where your jobs come from"
        description="Every job scored for you, by the system it came from."
      >
        {sources.length === 0 ? (
          <p className="text-sm text-muted-foreground">No scored jobs yet.</p>
        ) : (
          <>
            <SourceBars rows={sources} />
            <Counts>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Source</TableHead>
                    <TableHead className="text-right">Scored</TableHead>
                    <TableHead className="text-right">Average score</TableHead>
                    <TableHead className="text-right">Good</TableHead>
                    <TableHead className="text-right">Bad</TableHead>
                    <TableHead className="text-right">Saved</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sources.map((row) => (
                    <TableRow key={row.source}>
                      <TableCell>{SOURCE_LABELS[row.source] ?? row.source}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.scored}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {row.averageScore === null ? "–" : Math.round(row.averageScore)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{row.good}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.bad}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.pastNew}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Counts>
          </>
        )}
      </SectionCard>
    </div>
  );
}

/** The overall funnel: jobs reaching each stage and the rejected ones, each marked with its bar color. */
function FunnelTiles({ row }: { row: FunnelRow }) {
  const tiles = [
    ...FUNNEL_STAGES.map((stage) => ({ label: STATUS_LABELS[stage], value: row.reached[stage], dot: STAGE_DOTS[stage] })),
    { label: "Rejected", value: row.rejected, dot: "bg-rose-500" },
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {tiles.map((tile) => (
        <div
          key={tile.label}
          className={cn("rounded-lg border px-4 py-3", tile.label === "Rejected" && tile.value > 0 && `border-transparent ${TONES.rose}`)}
        >
          <dt className="flex items-center gap-1.5 text-xs">
            <span className={cn("size-2 rounded-full", tile.dot)} />
            {tile.label}
          </dt>
          <dd className={cn("mt-1 text-2xl font-semibold tabular-nums", tile.value === 0 && "text-muted-foreground")}>
            {tile.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const STAGE_DOTS: Record<(typeof FUNNEL_STAGES)[number], string> = {
  applied: "bg-zinc-500",
  interviewing: "bg-amber-400",
  offer: "bg-emerald-600",
};

const OUTCOMES = [
  { label: "Rejected", count: (row: FunnelRow) => row.rejected, color: "bg-rose-500 text-white" },
  {
    label: "No answer",
    count: (row: FunnelRow) => row.reached.applied - row.rejected - row.interviewing - row.offers,
    color: "bg-zinc-500 text-white",
  },
  { label: "Interviewing", count: (row: FunnelRow) => row.interviewing, color: "bg-amber-400 text-amber-950" },
  { label: "Offer", count: (row: FunnelRow) => row.offers, color: "bg-emerald-600 text-white" },
];

const FUNNEL_ROW = "grid grid-cols-[minmax(0,1fr)_3rem] gap-x-3 sm:grid-cols-[9rem_minmax(0,1fr)_3rem]";

/**
 * One bar per group splitting its applied jobs by outcome, each share as a percent inside it when it fits, and the jobs
 * applied.
 */
function FunnelRows({ title, rows }: { title: string; rows: FunnelRow[] }) {
  return (
    <div className="mt-5">
      <div className={`${FUNNEL_ROW} items-end`}>
        <h3 className="text-sm font-medium sm:col-span-2">{title}</h3>
        <span className="text-right text-xs text-muted-foreground">Applied</span>
      </div>
      <ul className="mt-2 space-y-3 sm:space-y-2">
        {rows.map((row) => (
          <li key={row.label} className={`${FUNNEL_ROW} items-center gap-y-1 text-sm`}>
            <span className="col-span-2 truncate text-muted-foreground sm:col-span-1">{row.label}</span>
            <div className="flex h-5 overflow-hidden rounded">
              {OUTCOMES.filter((outcome) => outcome.count(row) > 0).map((outcome) => (
                <div
                  key={outcome.label}
                  className={`@container flex items-center justify-center ${outcome.color}`}
                  style={{ width: `${(outcome.count(row) / row.reached.applied) * 100}%` }}
                >
                  <span className="text-[11px] tabular-nums @max-[2rem]:hidden">
                    {PERCENT.format(outcome.count(row) / row.reached.applied)}
                  </span>
                </div>
              ))}
            </div>
            <span className="text-right tabular-nums">{row.reached.applied}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Headline rejection numbers. */
function RejectionNumbers({ stats }: { stats: RejectionStats }) {
  return (
    <dl className="grid grid-cols-3 gap-4">
      <Figure
        value={stats.rejected}
        note={
          stats.afterInterview
            ? `${stats.beforeInterview} before an interview, ${stats.afterInterview} after`
            : "All before an interview"
        }
      />
      <Figure
        value={stats.medianDays === null ? "–" : `${Math.round(stats.medianDays)} days`}
        note="Median from applying to a rejection"
      />
      <Figure
        value={stats.averageScoreRejected === null ? "–" : Math.round(stats.averageScoreRejected)}
        note={
          stats.averageScoreProgressed === null
            ? "Average fit score"
            : `Average fit score, ${Math.round(stats.averageScoreProgressed)} for jobs that reached an interview`
        }
      />
    </dl>
  );
}

/** One number with a short note under it. */
function Figure({ value, note }: { value: ReactNode; note: string }) {
  return (
    <div className="flex flex-col-reverse justify-end">
      <dt className="mt-0.5 text-xs text-muted-foreground">{note}</dt>
      <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

/** The response rate as a ring that fills toward 100%. */
function ResponseTile({ rate }: { rate: number | null }) {
  const circumference = 2 * Math.PI * 18;
  return (
    <div className={cn("flex items-center gap-3 rounded-lg px-4 py-3", TONES.amber)}>
      <svg viewBox="0 0 46 46" className="size-12 shrink-0 -rotate-90" aria-hidden>
        <circle cx="23" cy="23" r="18" fill="none" strokeWidth="6" className="stroke-current opacity-20" />
        {rate ? (
          <circle
            cx="23"
            cy="23"
            r="18"
            fill="none"
            strokeWidth="6"
            strokeLinecap="round"
            className="stroke-current"
            strokeDasharray={`${rate * circumference} ${circumference}`}
          />
        ) : null}
      </svg>
      <div>
        <dt className="text-xs text-muted-foreground">Response rate</dt>
        <dd className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{rate === null ? "–" : PERCENT.format(rate)}</dd>
        <dd className="mt-0.5 text-xs text-muted-foreground">Interviewing or further</dd>
      </div>
    </div>
  );
}

/** Jobs scored per source as bars, with a dot on each bar's track at the source's average score out of 100. */
function SourceBars({ rows }: { rows: SourceStats[] }) {
  const most = Math.max(...rows.map((row) => row.scored));
  return (
    <div>
      <div className="grid grid-cols-[minmax(0,1fr)_3rem] gap-x-3 sm:grid-cols-[9rem_minmax(0,1fr)_3rem]">
        <span className="sm:col-span-2" />
        <span className="text-right text-xs text-muted-foreground">Scored</span>
      </div>
      <ul className="mt-2 space-y-3 sm:space-y-2">
        {rows.map((row) => (
          <li
            key={row.source}
            className="grid grid-cols-[minmax(0,1fr)_3rem] items-center gap-x-3 gap-y-1 text-sm sm:grid-cols-[9rem_minmax(0,1fr)_3rem]"
          >
            <span className="col-span-2 truncate text-muted-foreground sm:col-span-1">{SOURCE_LABELS[row.source] ?? row.source}</span>
            <div className="relative h-2.5 rounded-full bg-muted">
              <div className="h-2.5 rounded-full bg-teal-500/70" style={{ width: `${(row.scored / most) * 100}%` }} />
              {row.averageScore !== null && (
                <span
                  className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-amber-400"
                  style={{ left: `${row.averageScore}%` }}
                  title={`Average score ${Math.round(row.averageScore)}`}
                />
              )}
            </div>
            <span className="text-right tabular-nums">{row.scored}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-4 rounded-full bg-teal-500/70" />
          Jobs scored
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full bg-amber-400" />
          Average score, on a 0 to 100 track
        </span>
      </p>
    </div>
  );
}

/** A folded section holding the full numbers behind a chart. */
function Counts({ children }: { children: ReactNode }) {
  return (
    <details className="group mt-3">
      <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">Counts</summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}
