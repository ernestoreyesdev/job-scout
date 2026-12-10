import type { Metadata } from "next";
import { Suspense } from "react";

import { AccuracyTable } from "@/components/accuracy-table";
import { Lessons } from "@/components/lessons";
import { RejectionPatterns } from "@/components/rejection-patterns";
import { SectionCard } from "@/components/section-card";
import { StatTile } from "@/components/stat-tile";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageReady } from "@/components/web-vitals";
import { FUNNEL_STAGES, GHOST_JOB_DAYS, STATUS_LABELS } from "@/lib/db";
import { PERCENT } from "@/lib/format";
import {
  MIN_LABELED,
  accuracyByCut,
  funnel,
  rejectionStats,
  statsBySource,
  type FunnelJob,
  type FunnelRow,
  type RejectionStats,
} from "@/lib/insights";
import { getSignedInSource } from "@/lib/repository";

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

  return (
    <div className="mt-8 space-y-6">
      <PageReady />
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Jobs scored" value={jobs.length} />
        <StatTile label="Marked good or bad" value={marked.length} note={`${good} good, ${marked.length - good} bad`} />
        <StatTile label="Applied" value={overall?.reached.applied ?? 0} />
        <StatTile
          label="Response rate"
          value={overall?.responseRate == null ? "–" : PERCENT.format(overall.responseRate)}
          note="Interviewing or further"
        />
      </dl>

      <SectionCard
        collapsible
        title="Scoring accuracy"
        description="From the jobs you marked with thumbs up or down. Precision is how often a job at or above the cut is one you marked good; recall is how many of your good jobs reached it."
      >
        {marked.length < MIN_LABELED && (
          <p className="mb-3 rounded-lg bg-muted/50 px-3 py-2 text-sm">
            Mark {MIN_LABELED - marked.length} more {MIN_LABELED - marked.length === 1 ? "job" : "jobs"}, good and bad,
            before these numbers mean much.
          </p>
        )}
        <AccuracyTable rows={accuracyByCut(jobs)} />
        <p className="mt-3 text-xs text-muted-foreground">
          You can only mark jobs a search kept, and searches drop the lower-scored ones, so recall here counts good jobs
          among those you saw, not every good job that exists.
        </p>
      </SectionCard>

      <SectionCard
        collapsible
        title="What Job Scout has learned"
        description="Scoring weighs these preferences, learned from your ratings and applications. Ones you write count as firm rules."
      >
        <Lessons lessons={lessons} />
      </SectionCard>

      <SectionCard
        collapsible
        title="Applications"
        description="How far your applications got, from the status history on Jobs. A job counts for every stage up to the furthest it reached."
      >
        {overall ? (
          <>
            <FunnelTiles row={overall} />
            <OutcomeLegend />
            <FunnelRows title="By how it was added" rows={funnel(funnelJobs, (job) => ADDED_BY_LABELS[job.addedBy])} />
            <FunnelRows title="By source" rows={funnel(funnelJobs, (job) => SOURCE_LABELS[job.source] ?? job.source)} />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">No applications yet. Set a job to applied on the Tracker or Jobs.</p>
        )}
      </SectionCard>

      <SectionCard
        collapsible
        title="Rejections"
        description="Rejected applications beside the ones that reached an interview, from the status history."
      >
        {rejections.rejected ? (
          <RejectionNumbers stats={rejections} />
        ) : (
          <p className="text-sm text-muted-foreground">No rejected applications yet.</p>
        )}
      </SectionCard>

      <SectionCard
        collapsible
        title="Why applications may be failing"
        description="Issues shared by several rejected applications, what to try for each, and the roles they affected. Inferred from the postings and your resume."
      >
        <RejectionPatterns found={patterns} rejected={rejections.rejected} />
      </SectionCard>

      <SectionCard collapsible title="Possible ghost jobs" description={`Postings still listed ${GHOST_JOB_DAYS}+ days after they went up.`}>
        <p className="text-3xl font-semibold tabular-nums">{aging}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {aging === 1 ? "job is" : "jobs are"} flagged on the Tracker and Jobs, along with reposted ones.
        </p>
      </SectionCard>

      <SectionCard collapsible title="Where your jobs come from" description="Every job scored for you, by the system it came from.">
        {sources.length === 0 ? (
          <p className="text-sm text-muted-foreground">No scored jobs yet.</p>
        ) : (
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
        )}
      </SectionCard>
    </div>
  );
}

/** The overall funnel: jobs reaching each stage and the rejected ones. */
function FunnelTiles({ row }: { row: FunnelRow }) {
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {FUNNEL_STAGES.map((stage) => (
        <StatTile key={stage} label={STATUS_LABELS[stage]} value={row.reached[stage]} />
      ))}
      <StatTile label="Rejected" value={row.rejected} />
    </dl>
  );
}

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

/** The colors of the outcome bars. */
function OutcomeLegend() {
  return (
    <ul className="mt-6 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {OUTCOMES.map((outcome) => (
        <li key={outcome.label} className="flex items-center gap-1.5">
          <span className={`size-2.5 rounded-sm ${outcome.color}`} />
          {outcome.label}
        </li>
      ))}
    </ul>
  );
}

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
    <dl className="grid gap-3 sm:grid-cols-3">
      <StatTile
        label="Rejected"
        value={stats.rejected}
        note={
          stats.afterInterview
            ? `${stats.beforeInterview} before an interview, ${stats.afterInterview} after`
            : "All before an interview"
        }
      />
      <StatTile
        label="Days to a rejection"
        value={stats.medianDays === null ? "–" : Math.round(stats.medianDays)}
        note="Median from applying"
      />
      <StatTile
        label="Average fit score"
        value={stats.averageScoreRejected === null ? "–" : Math.round(stats.averageScoreRejected)}
        note={
          stats.averageScoreProgressed !== null &&
          `${Math.round(stats.averageScoreProgressed)} for jobs that reached an interview`
        }
      />
    </dl>
  );
}
