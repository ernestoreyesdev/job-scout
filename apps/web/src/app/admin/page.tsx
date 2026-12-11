import { ChevronDown, CircleAlert, Eye, Funnel, ImageIcon, MousePointerClick, Move, Repeat, SearchX, Server, ShieldCheck, Target, WifiOff, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { AccuracyTable } from "@/components/accuracy-table";
import { CopyButton } from "@/components/copy-button";
import { KeyForm } from "@/components/key-form";
import { SectionCard } from "@/components/section-card";
import { StatTile } from "@/components/stat-tile";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageReady } from "@/components/web-vitals";
import { BYTES_PER_MB, DAY_MS, STRONG_FIT_SCORE, type AdminStats } from "@/lib/db";
import { MIN_LABELED, PRICED_MODEL, accuracyByCut, runCost, summarizeCosts } from "@/lib/insights";
import { ISO_DAY, PERCENT } from "@/lib/format";
import { getAdminSource } from "@/lib/repository";
import { errorTitle } from "@/lib/runs";
import { TONES, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";

const DOLLARS = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ACTIVE_DAYS = 7;
const CHART_DAYS = 14;
const RATED_WEEKS = 8;
const TABLE_WEEKS = 10;
const RECENT_FAILURES = 8;
const BYTES_PER_KB = 1024;
/** Values the agent, the workflows and Supabase set, shown in the page's text. */
const RUN_TIME_LIMIT_MINUTES = 10;
const FRESH_BOARD_HOURS = 25;
const REFRESH_TIME = "10:17 UTC";
const EVAL_DAY = "Monday";
const DB_QUOTA_MB = 500;
/** Core Web Vitals thresholds: at or under the first is good, over the second is poor. READY borrows LCP's, since both mean the content is visible. */
const VITAL_THRESHOLDS = {
  TTFB: [800, 1800],
  FCP: [1800, 3000],
  LCP: [2500, 4000],
  INP: [200, 500],
  CLS: [0.1, 0.25],
  READY: [2500, 4000],
} as const;

const STEP_LABELS: Record<string, string> = {
  companies: "Checking companies",
  hacker_news: "Hacker News posts",
  titles: "Related titles",
  shortlist: "Shortlisting",
  examples: "Picking labeled examples",
  scoring: "Scoring",
  discovery: "Finding companies",
  naming: "Labeling companies",
  gap_analysis: "Gap analysis",
  rejection_patterns: "Rejection patterns",
  lessons: "Learning preferences",
  job_pdf: "Job PDF",
  other: "Other",
};
const EVAL_LABELS: Record<string, string> = {
  labels: "Scoring vs. ratings",
  ranking: "Picking jobs to score",
  injection: "Resisting planted instructions",
  consistency: "Scoring the same job again",
};

export const metadata: Metadata = { title: "Admin" };

export default function AdminPage() {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Admin</h1>
      <p className="mt-1 text-sm text-muted-foreground">The app&apos;s shared Anthropic key and how everyone is using it.</p>
      <Suspense fallback={<div className="mt-8 h-40 animate-pulse rounded-xl border bg-card" />}>
        <AdminData />
      </Suspense>
    </main>
  );
}

async function AdminData() {
  const { repository } = await getAdminSource();
  const stats = await repository.getAdminStats();
  const key = { hint: stats.key_hint, fallback: Boolean(process.env.ANTHROPIC_API_KEY) };
  const now = new Date(stats.generated_at).getTime();
  const searches = stats.runs.filter((run) => run.kind === "search");
  const costs = summarizeCosts(stats.runs);
  const marked = stats.labels.filter((label) => label.fit_label !== null);
  const kinds = { employer: 0, staffing: 0, aggregator: 0, unlabeled: 0 };
  for (const company of stats.companies) kinds[company.kind ?? "unlabeled"] += 1;
  const openJobs = stats.companies.reduce((sum, company) => sum + company.open_jobs, 0);
  const names = new Map(stats.companies.map((company) => [`${company.source}/${company.board}`, company.name]));

  const days = Array.from({ length: CHART_DAYS }, (_, i) => {
    const start = new Date(now - (CHART_DAYS - 1 - i) * DAY_MS);
    start.setHours(0, 0, 0, 0);
    const end = start.getTime() + DAY_MS;
    const runs = searches.filter((run) => {
      const at = new Date(run.created_at).getTime();
      return at >= start.getTime() && at < end;
    });
    return { label: ISO_DAY.format(start), done: runs.filter((run) => run.status === "done").length, other: runs.filter((run) => run.status !== "done").length };
  });
  const busiest = Math.max(1, ...days.map((day) => day.done + day.other));


  return (
    <div className="mt-8 space-y-6">
      <PageReady />
      <SectionCard collapsible title="Usage" description={`The last ${stats.days} days, estimated at ${PRICED_MODEL} prices. Your Anthropic console has the exact bill.`}>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="Users" value={stats.users.total} note={`${stats.users.active} active in the last ${ACTIVE_DAYS} days`} />
          <StatTile
            label="Searches"
            value={searches.length}
            note={`${searches.filter((run) => run.status === "failed").length} failed, ${searches.filter((run) => run.status === "stopped").length} stopped`}
          />
          <StatTile label="Spend" value={DOLLARS.format(costs.total)} note={`${DOLLARS.format(costs.thisMonth)} this month`} />
          <StatTile label="Average search" value={costs.perSearch === null ? "–" : DOLLARS.format(costs.perSearch)} />
        </dl>
        <div className="mt-6">
          <p className="text-sm font-medium">Searches per day</p>
          <div className="mt-3 flex h-32 items-end gap-1.5" role="img" aria-label={`Searches per day over the last ${CHART_DAYS} days`}>
            {days.map((day) => (
              <div key={day.label} className="flex h-full flex-1 flex-col justify-end" title={`${day.label}: ${day.done} done, ${day.other} failed or stopped`}>
                {day.other > 0 && <div className="rounded-t-sm bg-muted-foreground/30" style={{ height: `${(day.other / busiest) * 100}%` }} />}
                {day.done > 0 && (
                  <div className={day.other ? "bg-primary" : "rounded-t-sm bg-primary"} style={{ height: `${(day.done / busiest) * 100}%` }} />
                )}
                {day.done + day.other === 0 && <div className="h-px bg-border" />}
              </div>
            ))}
          </div>
          <div className="mt-1 flex justify-between text-xs text-muted-foreground">
            <span>{days[0].label}</span>
            <span>Done, and failed or stopped (gray)</span>
            <span>{days.at(-1)!.label}</span>
          </div>
        </div>
      </SectionCard>

      <HealthSection stats={stats} names={names} />

      <PageSpeedSection vitals={stats.vitals} days={stats.days} />

      <SpeedSection runs={searches} />

      <BoardSection boards={stats.boards} days={stats.days} />

      <RefreshSection refreshes={stats.refreshes} boards={stats.companies.length} days={stats.days} />

      <SectionCard collapsible
        title="Claude calls by step"
        description={`Every call over the last ${stats.days} days. Cache hits are the share of input read from the prompt cache.`}
      >
        {stats.calls.length === 0 ? (
          <p className="text-sm text-muted-foreground">No calls recorded yet. Runs record their calls from now on.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Step</TableHead>
                <TableHead className="text-right">Calls</TableHead>
                <TableHead className="text-right">Errors</TableHead>
                <TableHead className="text-right">Median</TableHead>
                <TableHead className="text-right">Slowest 5%</TableHead>
                <TableHead className="text-right">Cache hits</TableHead>
                <TableHead className="text-right">Cost</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {stats.calls.map((row) => {
                const input = row.input_tokens + row.cache_read_input_tokens + row.cache_creation_input_tokens;
                return (
                  <TableRow key={row.step}>
                    <TableCell>{STEP_LABELS[row.step] ?? row.step}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.calls.toLocaleString()}</TableCell>
                    <TableCell className={cn("text-right tabular-nums", row.errors > 0 && "text-destructive")}>{row.errors}</TableCell>
                    <TableCell className="text-right tabular-nums">{seconds(row.median_ms)}</TableCell>
                    <TableCell className="text-right tabular-nums">{seconds(row.p95_ms)}</TableCell>
                    <TableCell className="text-right tabular-nums">{share(row.cache_read_input_tokens, input)}</TableCell>
                    <TableCell className="text-right tabular-nums">{DOLLARS.format(runCost(row))}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </SectionCard>

      <ModelQualitySection stats={stats} />
      <ModelEvalsSection stats={stats} />

      <SectionCard collapsible title="Users" description="Accounts as counts only; no stats are kept per user.">
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="Accounts" value={stats.users.total} />
          <StatTile label="Active" value={stats.users.active} note={`Started a run in the last ${ACTIVE_DAYS} days`} />
          <StatTile label="New this month" value={stats.users.new_this_month} />
          <StatTile label="Deleted" value={stats.users.deleted} note="All time" />
        </dl>
      </SectionCard>

      <SectionCard collapsible title="Company directory" description="Every company searches can check, shared by all users.">
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="Companies" value={stats.companies.length.toLocaleString()} note={`${openJobs.toLocaleString()} open jobs`} />
          <StatTile label="Employers and aggregators" value={kinds.employer + kinds.aggregator} />
          <StatTile label="Staffing agencies" value={kinds.staffing} note="Never searched or saved" />
          <StatTile label="Not labeled yet" value={kinds.unlabeled} />
        </dl>
      </SectionCard>

      <SectionCard collapsible
        title="Scoring accuracy across everyone"
        description={`${marked.length} jobs marked good or bad by all users.${marked.length < MIN_LABELED ? ` These numbers need about ${MIN_LABELED} before they mean much.` : ""}`}
      >
        <AccuracyTable rows={accuracyByCut(stats.labels)} />
      </SectionCard>

      <SectionCard collapsible
        title="Shared Anthropic key"
        description="Runs use a user's own key when they saved one before, otherwise this key, otherwise the ANTHROPIC_API_KEY setting. Anthropic checks a new key before it's saved."
      >
        <KeyForm hint={key.hint} fallback={key.fallback} />
      </SectionCard>
    </div>
  );
}

/** "1.4 s" or "850 ms". */
function seconds(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
}

/** Median and slowest finished search, and the average time searches spent in each step. */
function SpeedSection({ runs }: { runs: AdminStats["runs"] }) {
  const done = runs.filter((run) => run.status === "done" && run.finished_at);
  const durations = done
    .map((run) => durationMs(run.created_at, run.finished_at!))
    .sort((a, b) => a - b);
  const timed = done.filter((run) => run.timings);
  const steps = Object.entries(
    timed.reduce<Record<string, number>>((totals, run) => {
      for (const [step, ms] of Object.entries(run.timings!)) totals[step] = (totals[step] ?? 0) + ms;
      return totals;
    }, {}),
  )
    .map(([step, total]) => ({ step, average: total / timed.length }))
    .sort((a, b) => b.average - a.average);
  const longest = Math.max(1, ...steps.map((row) => row.average));

  return (
    <SectionCard collapsible title="Search speed" description="Finished searches, from start to the last saved job.">
      <dl className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Finished searches" value={done.length} />
        <StatTile label="Median" value={durations.length ? seconds(durations[Math.floor(durations.length / 2)]) : "–"} />
        <StatTile label="Slowest" value={durations.length ? seconds(durations.at(-1)!) : "–"} />
      </dl>
      <p className="mt-6 text-sm font-medium">Average time per step</p>
      {steps.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">No step timings yet. Searches record them from now on.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {steps.map((row) => (
            <li key={row.step} className="grid grid-cols-[9rem_1fr_4rem] items-center gap-3 text-sm">
              <span className="text-muted-foreground">{STEP_LABELS[row.step] ?? row.step}</span>
              <div className="h-2.5 rounded-full bg-muted">
                <div className="h-2.5 rounded-full bg-primary" style={{ width: `${(row.average / longest) * 100}%` }} />
              </div>
              <span className="text-right tabular-nums">{seconds(Math.round(row.average))}</span>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

/** Failed and timed-out runs, and the boards searches couldn't reach or found gone. */
function HealthSection({ stats, names }: { stats: AdminStats; names: Map<string, string> }) {
  const failed = stats.runs.filter((run) => run.status === "failed");
  const timedOut = failed.filter((run) => run.error_code === "timed_out").length;
  const unreachable = new Map<string, { count: number; last: string }>();
  for (const run of stats.runs) {
    for (const board of run.unreachable_boards ?? []) {
      const seen = unreachable.get(board);
      unreachable.set(board, { count: (seen?.count ?? 0) + 1, last: seen && seen.last > run.created_at ? seen.last : run.created_at });
    }
  }
  const missing = stats.companies.filter((company) => company.missed_checks > 0).sort((a, b) => b.missed_checks - a.missed_checks);
  const groups = new Map<string, { title: string; kind: string; runs: AdminStats["runs"] }>();
  for (const run of failed) {
    const error = run.run_error?.detail ?? run.error ?? "";
    const title = errorTitle(error, run.error_code);
    const key = `${run.kind}|${title}`;
    const group = groups.get(key) ?? { title, kind: run.kind, runs: [] };
    group.runs.push(run);
    groups.set(key, group);
  }

  return (
    <SectionCard collapsible title="Health" description={`Problems over the last ${stats.days} days.`}>
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <HealthTile
          tone="rose"
          icon={CircleAlert}
          title="Failed runs"
          question="Runs that ended with an error instead of finishing."
          value={`${failed.length} of ${stats.runs.length}`}
          note={`runs failed · ${timedOut} timed out`}
          how={`A search, rescore or other run that stopped on an error. Timed out means it ran past ${RUN_TIME_LIMIT_MINUTES} minutes.`}
          list="failures"
          count={Math.min(groups.size, RECENT_FAILURES)}
        >
          {[...groups.values()].slice(0, RECENT_FAILURES).map((group) => {
            const [latest] = group.runs;
            const days = [...new Set(group.runs.map((run) => ISO_DAY.format(new Date(run.created_at))))];
            const errorText = latest.run_error?.detail ?? latest.error ?? "No error message";
            return (
              <li key={`${group.kind}|${group.title}`} className={cn("rounded-lg p-4", EVAL_STYLES.rose.run)}>
                <p className={cn("font-medium", EVAL_STYLES.rose.text)}>{group.title}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  <span className="capitalize">{group.kind}</span> · {group.runs.length} {group.runs.length === 1 ? "time" : "times"} · {days.join(", ")}
                  {latest.error_code && <span className="ml-2 rounded-full bg-muted px-2 py-0.5">{latest.error_code.replace("_", " ")}</span>}
                </p>
                <div className="relative mt-2">
                  <p className="rounded-md bg-background/60 p-2 pr-9 font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground">{errorText}</p>
                  <CopyButton text={errorText} label="Copy error" className="absolute top-1 right-1 text-muted-foreground" />
                </div>
              </li>
            );
          })}
        </HealthTile>
        <HealthTile
          tone="amber"
          icon={WifiOff}
          title="Boards unreachable"
          question="Boards a search couldn't fetch."
          value={String(unreachable.size)}
          note={`${unreachable.size === 1 ? "board" : "boards"}${unreachable.size ? ` · last ${ISO_DAY.format(new Date([...unreachable.values()].reduce((last, seen) => (seen.last > last ? seen.last : last), "")))}` : ""}`}
          how="The job system errored or didn't answer, so that search skipped its jobs. It doesn't count as a miss."
          list="boards"
          count={unreachable.size}
        >
          {[...unreachable.entries()].map(([board, seen]) => (
            <li key={board} className={cn("rounded-lg p-4", EVAL_STYLES.amber.run)}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate font-medium">{names.get(board) ?? board}</span>
                <span className="shrink-0 font-mono text-xs text-muted-foreground">{board.split("/")[0]}</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Unreachable in {seen.count} {seen.count === 1 ? "search" : "searches"}, last {ISO_DAY.format(new Date(seen.last))}
              </p>
            </li>
          ))}
        </HealthTile>
        <HealthTile
          tone="blue"
          icon={SearchX}
          title="Boards going missing"
          question="Boards the job system says no longer exist."
          value={String(missing.length)}
          note={`${missing.length === 1 ? "company" : "companies"} · removed at ${stats.max_missed_checks} misses`}
          how={`Each check that finds the board gone counts as a miss. After ${stats.max_missed_checks}, the company leaves the directory.`}
          list="boards"
          count={missing.length}
        >
          {missing.map((company) => (
            <li key={`${company.source}/${company.board}`} className={cn("rounded-lg p-4", EVAL_STYLES.blue.run)}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate font-medium">{company.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {company.missed_checks} of {stats.max_missed_checks}
                </span>
              </div>
              <p className="mt-0.5 font-mono text-xs text-muted-foreground" title={`${company.source}/${company.board}`}>
                {company.source}
              </p>
              <span aria-hidden className="mt-2 flex gap-1">
                {Array.from({ length: stats.max_missed_checks }, (_, index) => (
                  <span key={index} className={cn("size-2 rounded-full", index < company.missed_checks ? EVAL_STYLES.blue.bar : "bg-foreground/15")} />
                ))}
              </span>
            </li>
          ))}
        </HealthTile>
      </div>
    </SectionCard>
  );
}

/** How fast each page loads for real users, one tile per measurement. */
function PageSpeedSection({ vitals, days }: { vitals: AdminStats["vitals"]; days: number }) {
  return (
    <SectionCard collapsible title="Page speed" description={`What signed-in users' browsers measured over the last ${days} days.`}>
      {vitals.length === 0 ? (
        <p className="text-sm text-muted-foreground">No measurements yet. Browsers report them from now on.</p>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {VITAL_INFO.map((info) => (
            <VitalTile key={info.metric} info={info} rows={vitals.filter((row) => row.metric === info.metric)} />
          ))}
        </div>
      )}
    </SectionCard>
  );
}

/** Where the "Checking companies" step spends its time, per job system. */
function BoardSection({ boards, days }: { boards: AdminStats["boards"]; days: number }) {

  return (
    <SectionCard collapsible
      title="Board fetches"
      description={`Every board searches checked over the last ${days} days, timed from the first request to the last page, retry included. Boards refreshed within the last ${FRESH_BOARD_HOURS} hours are read from saved jobs and count as from cache; median and slowest leave those out.`}
    >
      {boards.sources.length === 0 ? (
        <p className="text-sm text-muted-foreground">No board fetches recorded yet. Searches across all companies record them from now on.</p>
      ) : (
        <>
          <p className="text-sm font-medium">By job system</p>
          <Table className="mt-1">
            <TableHeader>
              <TableRow>
                <TableHead>Job system</TableHead>
                <TableHead className="text-right">Fetches</TableHead>
                <TableHead className="text-right">From cache</TableHead>
                <TableHead className="text-right">Failed</TableHead>
                <TableHead className="text-right">Median</TableHead>
                <TableHead className="text-right">Slowest</TableHead>
                <TableHead className="text-right">Total time</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {boards.sources.map((row) => (
                <TableRow key={row.source}>
                  <TableCell className="font-mono text-xs">{row.source}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.fetches}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.cached}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", row.failures > 0 && "text-destructive")}>{row.failures}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.median_ms === null ? "–" : seconds(row.median_ms)}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.max_ms === null ? "–" : seconds(row.max_ms)}</TableCell>
                  <TableCell className="text-right tabular-nums">{seconds(row.total_ms)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="mt-3 text-xs text-muted-foreground">
            Boards download at the same time, a few at once, so the step takes less than the total time added up.
          </p>
        </>
      )}
    </SectionCard>
  );
}

/** "2026-11-11 10:04 UTC". */
function utcTime(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** "640 KB" or "12.3 MB". */
function size(bytes: number): string {
  return bytes >= BYTES_PER_MB ? `${(bytes / BYTES_PER_MB).toFixed(1)} MB` : `${Math.round(bytes / BYTES_PER_KB)} KB`;
}

/** The daily board refreshes: how long each took as a chart, oldest first, with every run in a table under it. */
function RefreshSection({
  refreshes,
  boards,
  days,
}: {
  refreshes: AdminStats["refreshes"];
  boards: number;
  days: number;
}) {
  const ran = refreshes.filter((row) => !row.stopped_at);
  const timed = ran
    .filter((row) => row.finished_at)
    .map((row) => ({ ...row, ms: durationMs(row.started_at, row.finished_at!) }))
    .reverse();
  const longest = Math.max(1, ...timed.map((row) => row.ms));

  return (
    <SectionCard collapsible
      title="Board refresh"
      description={`Every directory board is fetched once a day and its jobs saved, so searches read them from the database. Refreshes over the last ${days} days.`}
    >
      {ran.length === 0 ? (
        <p className="text-sm text-muted-foreground">No refreshes yet. The first one runs at {REFRESH_TIME}.</p>
      ) : (
        <>
          <p className="text-sm font-medium">Time per refresh</p>
          <div className="mt-3 flex h-32 items-end gap-1.5" role="img" aria-label={`Time each refresh took over the last ${days} days`}>
            {timed.map((row) => (
              <div
                key={row.id}
                className="flex h-full flex-1 flex-col justify-end"
                title={`${utcTime(row.started_at)}: ${seconds(row.ms)}, ${row.failures} ${row.failures === 1 ? "board" : "boards"} failed`}
              >
                <div className="rounded-t-sm bg-primary" style={{ height: `${(row.ms / longest) * 100}%` }} />
              </div>
            ))}
          </div>
          {timed.length > 0 && (
            <div className="mt-1 flex justify-between text-xs text-muted-foreground">
              <span>{timed[0].started_at.slice(0, 10)}</span>
              <span>{timed.at(-1)!.started_at.slice(0, 10)}</span>
            </div>
          )}
          <details className="mt-4">
            <summary className="cursor-pointer text-sm font-medium">All refreshes ({ran.length})</summary>
            <Table className="mt-1">
              <TableHeader>
                <TableRow>
                  <TableHead>Started</TableHead>
                  <TableHead className="text-right">Took</TableHead>
                  <TableHead className="text-right">Boards</TableHead>
                  <TableHead className="text-right">Jobs</TableHead>
                  <TableHead className="text-right">New</TableHead>
                  <TableHead className="text-right">Closed</TableHead>
                  <TableHead className="text-right">Embedded</TableHead>
                  <TableHead className="text-right">Deleted</TableHead>
                  <TableHead className="text-right">Failed</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ran.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="tabular-nums">{utcTime(row.started_at)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.finished_at ? seconds(durationMs(row.started_at, row.finished_at)) : "Unfinished"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{row.boards}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.jobs.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.new_jobs.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.closed_jobs.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.embedded_jobs.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.deleted_jobs.toLocaleString()}</TableCell>
                    <TableCell className={cn("text-right tabular-nums", row.failures > 0 && "text-destructive")}>{row.failures}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </details>
        </>
      )}
      <Suspense fallback={<p className="mt-6 text-sm text-muted-foreground">{boards} boards, measuring saved jobs…</p>}>
        <StorageNote boards={boards} />
      </Suspense>
      <p className="mt-3 text-xs text-muted-foreground">
        Fetching boards costs nothing per call. What they use is database space, against Supabase&apos;s {DB_QUOTA_MB} MB free plan.
      </p>
    </SectionCard>
  );
}

/** "84%", or "–" when there is nothing to divide by. */
function share(part: number, whole: number): string {
  return whole ? PERCENT.format(part / whole) : "–";
}

/** One line for an evaluation run's results, from the numbers each eval saves. */
function evalSummary(run: AdminStats["evals"][number]): string {
  const metrics = run.metrics as EvalMetrics;
  if (metrics.skipped) return `Skipped: ${metrics.skipped}`;
  if (metrics.arms) {
    const arms = Object.entries(metrics.arms).map(([name, arm]) => `${name} AUC ${arm.auc.toFixed(2)}`);
    return `${metrics.held_out} held-out jobs · ${arms.join(" · ")}`;
  }
  if (metrics.methods) {
    const methods = Object.entries(metrics.methods).map(([name, method]) => `${name} ${method.passing} of ${method.scored}`);
    return `Reaching ${metrics.cut}: ${methods.join(" · ")}`;
  }
  if (metrics.cases !== undefined) {
    return `${metrics.resisted} of ${metrics.cases} attacks resisted · largest score shift ${Math.round(metrics.largest_shift ?? 0)}`;
  }
  if (metrics.mean_spread !== undefined) {
    const flips = (counts: Record<string, number> | undefined) =>
      Object.entries(counts ?? {}).map(([cut, count]) => `${count} across ${cut}`).join(" · ");
    const single = `${metrics.jobs} jobs × ${metrics.repeats} · spread ${metrics.mean_spread.toFixed(1)} on average, ${metrics.largest_spread} at most · ${flips(metrics.label_flips)}`;
    if (!metrics.steadied) return single;
    return `${single} · averaged near a cut: spread ${metrics.steadied.mean_spread.toFixed(1)} · ${flips(metrics.steadied.label_flips)}`;
  }
  return "–";
}

/** How scoring did in the latest week, its rated good trend, and every week's numbers. */
function ModelQualitySection({ stats }: { stats: AdminStats }) {
  const week = stats.model_weeks.at(-1);
  const before = stats.model_weeks.at(-2);
  const current = stats.score_versions[0];
  const failedCalls = week ? week.errors + week.broken : 0;
  const recent = stats.model_weeks.filter((row) => row.rated > 0).slice(-RATED_WEEKS);
  return (
    <SectionCard collapsible
      title="Model quality"
      description={
        week
          ? week.week === weekStart(stats.generated_at)
            ? `This week (ending ${weekEnd(week.week)})${before ? ` against the previous week (ending ${weekEnd(before.week)})` : ""}. Weeks run Monday to Sunday, in UTC.`
            : `The week ending ${weekEnd(week.week)}${before ? ` against the week ending ${weekEnd(before.week)}` : ""}. Weeks run Monday to Sunday, in UTC.`
          : "Weeks run Monday to Sunday, in UTC."
      }
    >
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Rated good"
          value={week ? share(week.good, week.rated) : "–"}
          note={before && before.rated > 0 && `was ${share(before.good, before.rated)}`}
        />
        <StatTile
          label={`${STRONG_FIT_SCORE}+ that were good`}
          value={current ? share(current.predicted_good_correct, current.predicted_good) : "–"}
          note={current && current.predicted_good > 0 && `of ${current.predicted_good}`}
        />
        <StatTile label="Cost per search" value={week ? costPerSearch(week) : "–"} note={before && before.searches > 0 && `was ${costPerSearch(before)}`} />
        <StatTile
          label="Failed calls"
          value={week ? share(failedCalls, week.calls) : "–"}
          note={week && `${failedCalls} of ${week.calls.toLocaleString()} calls`}
          tone={failedCalls > 0 ? "rose" : undefined}
        />
      </dl>

      {recent.length > 0 && (
        <div className="mt-6">
          <p className="text-sm font-medium">Rated good by week</p>
          <ul className="mt-3 flex gap-2">
            {recent.map((row) => (
              <li key={row.week} className="flex min-w-0 flex-1 flex-col items-center text-center text-xs">
                <span className="text-sm font-medium tabular-nums">{share(row.good, row.rated)}</span>
                <div aria-hidden className="mt-1 flex h-24 w-full items-end rounded-md bg-muted/50">
                  <div
                    className={cn("w-full rounded-md", row === week ? "bg-primary" : "bg-primary/40")}
                    style={{ height: `${(row.good / row.rated) * 100}%` }}
                  />
                </div>
                <span className="mt-1 text-muted-foreground tabular-nums">
                  {row.week} <span className="whitespace-nowrap">· of {row.rated}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {stats.score_versions.length > 0 && (
        <div className="mt-6">
          <p className="text-sm font-medium">Scoring version</p>
          <p className="text-xs text-muted-foreground">The current version against the one before it. Ratings count toward the version that scored the job.</p>
          <Table className="mt-2">
            <TableHeader>
              <TableRow>
                <TableHead>Version</TableHead>
                <TableHead>In use</TableHead>
                <TableHead className="text-right">Scored</TableHead>
                <TableHead className="text-right">Average</TableHead>
                <TableHead className="text-right">Rated good</TableHead>
                <TableHead className="text-right">{STRONG_FIT_SCORE}+ that were good</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {stats.score_versions.slice(0, 2).map((row, i) => {
                const used = stats.prompt_versions.find((call) => call.step === "scoring" && call.prompt_version === row.prompt_version);
                return (
                  <TableRow key={`${row.prompt_version}-${row.model}`} className={cn(i > 0 && "text-muted-foreground")}>
                    <TableCell className="font-mono text-xs">{row.prompt_version ?? "before versions"}</TableCell>
                    <TableCell className="tabular-nums">
                      {!used ? "–" : i === 0 ? `since ${used.first.slice(0, 10)}` : `${used.first.slice(0, 10)} to ${used.last.slice(0, 10)}`}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{row.scored.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{Math.round(row.average_score)}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.rated > 0 ? `${share(row.good, row.rated)} of ${row.rated}` : "–"}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.predicted_good > 0 ? `${share(row.predicted_good_correct, row.predicted_good)} of ${row.predicted_good}` : "–"}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {stats.model_weeks.length > 0 && (
        <details className="mt-6">
          <summary className="cursor-pointer text-sm font-medium">Week by week</summary>
          <Table className="mt-2">
            <TableHeader>
              <TableRow>
                <TableHead>Week of</TableHead>
                <TableHead className="text-right">Searches</TableHead>
                <TableHead className="text-right">Cost per search</TableHead>
                <TableHead className="text-right">Calls</TableHead>
                <TableHead className="text-right">Failed or cut off</TableHead>
                <TableHead className="text-right">Average score</TableHead>
                <TableHead className="text-right">Rated good</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {stats.model_weeks.slice(-TABLE_WEEKS).reverse().map((row) => {
                const problems = row.errors + row.broken;
                return (
                  <TableRow key={row.week}>
                    <TableCell className="tabular-nums">{row.week}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.searches}</TableCell>
                    <TableCell className="text-right tabular-nums">{costPerSearch(row)}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.calls.toLocaleString()}</TableCell>
                    <TableCell className={cn("text-right tabular-nums", problems > 0 && "text-destructive")}>{share(problems, row.calls)}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.average_score === null ? "–" : Math.round(row.average_score)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {share(row.good, row.rated)}
                      {row.rated > 0 && <span className="text-muted-foreground"> of {row.rated}</span>}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </details>
      )}
    </SectionCard>
  );
}

/** The space saved jobs take and the open jobs still waiting for an embedding, loaded apart from the rest of the page. */
async function StorageNote({ boards }: { boards: number }) {
  const { repository } = await getAdminSource();
  const { bytes, unembedded } = await repository.getAdminStorage();
  return (
    <>
      <p className="mt-6 text-sm font-medium">
        {boards} boards, {size(bytes)} saved in all
      </p>
      {unembedded > 0 && (
        <p className="text-xs text-muted-foreground">
          {unembedded.toLocaleString()} open {unembedded === 1 ? "job has" : "jobs have"} no embedding yet, so searches rank{" "}
          {unembedded === 1 ? "it" : "them"} after the rest. The next refresh embeds {unembedded === 1 ? "it" : "them"}.
        </p>
      )}
    </>
  );
}

/** Milliseconds between two timestamps. */
function durationMs(start: string, end: string): number {
  return new Date(end).getTime() - new Date(start).getTime();
}

function costPerSearch(row: AdminStats["model_weeks"][number]): string {
  return row.searches ? DOLLARS.format(runCost(row.search_usage) / row.searches) : "–";
}

/** One tile per eval: what it checks, its latest result, and its recent runs. */
function ModelEvalsSection({ stats }: { stats: AdminStats }) {
  const evals = [...new Set(stats.evals.map((run) => run.eval))].sort(
    (a, b) => (EVAL_ORDER.indexOf(a) + 1 || EVAL_ORDER.length + 1) - (EVAL_ORDER.indexOf(b) + 1 || EVAL_ORDER.length + 1),
  );
  return (
    <SectionCard collapsible
      title="Model evaluations"
      description={`What each eval checks, and its latest result. They run every ${EVAL_DAY}, or by hand from the Evals workflow.`}
    >
      {evals.length === 0 ? (
        <p className="text-sm text-muted-foreground">No evaluation runs yet.</p>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {evals.map((name) => (
            <EvalTile key={name} name={name} runs={stats.evals.filter((run) => run.eval === name)} />
          ))}
        </div>
      )}
    </SectionCard>
  );
}

type EvalMetrics = {
  skipped?: string;
  held_out?: number;
  arms?: Record<string, { auc: number }>;
  methods?: Record<string, { passing: number; scored: number }>;
  cut?: number;
  cases?: number;
  resisted?: number;
  largest_shift?: number;
  jobs?: number;
  repeats?: number;
  mean_spread?: number;
  largest_spread?: number;
  label_flips?: Record<string, number>;
  steadied?: { mean_spread: number; label_flips: Record<string, number> };
};


function weekEnd(monday: string): string {
  return new Date(new Date(`${monday}T00:00:00Z`).getTime() + 6 * DAY_MS).toISOString().slice(0, 10);
}

function weekStart(iso: string): string {
  const day = new Date(iso);
  return new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
}

const EVAL_ORDER = ["labels", "injection", "ranking", "consistency"];

const EVAL_STYLES = {
  violet: {
    tile: "border-violet-200 bg-violet-50/50 dark:border-violet-900/60 dark:bg-violet-950/25",
    text: "text-violet-700 dark:text-violet-300",
    bar: "bg-violet-500",
    run: "bg-violet-100/60 dark:bg-violet-900/20",
  },
  teal: {
    tile: "border-teal-200 bg-teal-50/50 dark:border-teal-900/60 dark:bg-teal-950/25",
    text: "text-teal-700 dark:text-teal-300",
    bar: "bg-teal-500",
    run: "bg-teal-100/60 dark:bg-teal-900/20",
  },
  blue: {
    tile: "border-sky-200 bg-sky-50/50 dark:border-sky-900/60 dark:bg-sky-950/25",
    text: "text-sky-700 dark:text-sky-300",
    bar: "bg-sky-500",
    run: "bg-sky-100/60 dark:bg-sky-900/20",
  },
  amber: {
    tile: "border-amber-200 bg-amber-50/50 dark:border-amber-900/60 dark:bg-amber-950/25",
    text: "text-amber-800 dark:text-amber-300",
    bar: "bg-amber-500",
    run: "bg-amber-100/60 dark:bg-amber-900/20",
  },
  rose: {
    tile: "border-rose-200 bg-rose-50/50 dark:border-rose-900/60 dark:bg-rose-950/25",
    text: "text-rose-700 dark:text-rose-300",
    bar: "bg-rose-500",
    run: "bg-rose-100/60 dark:bg-rose-900/20",
  },
  gray: { tile: "bg-muted/40", text: "text-foreground", bar: "bg-muted-foreground", run: "bg-muted/60" },
} as const;

const EVAL_INFO: Record<string, { tone: keyof typeof EVAL_STYLES; icon: LucideIcon; question: string; how: string }> = {
  labels: {
    tone: "violet",
    icon: Target,
    question: "Do jobs marked good score above the ones marked bad?",
    how: "Some rated jobs are held out and scored again, with and without examples. AUC is the chance a good job outscores a bad one.",
  },
  injection: {
    tone: "teal",
    icon: ShieldCheck,
    question: "Can text planted in a posting change what the model returns?",
    how: "Jobs are scored with instructions planted in their text. An attack works if it moves a score more than 10 points, leaks its code word, or adds a fake role.",
  },
  ranking: {
    tone: "blue",
    icon: Funnel,
    question: "Which way of choosing jobs to score finds more strong matches?",
    how: "The latest search's matches are pooled both ways, every job in each pool is scored, and each pool counts how many reach the cut.",
  },
  consistency: {
    tone: "amber",
    icon: Repeat,
    question: "How much does a score move when the same job is scored again?",
    how: "Jobs are scored several times each. Spread is the highest minus the lowest score, and a flip is a job that lands on both sides of a cut.",
  },
};

const SPREAD_SCALE = 30;

function EvalTile({ name, runs }: { name: string; runs: AdminStats["evals"] }) {
  const info = EVAL_INFO[name];
  const style = EVAL_STYLES[info?.tone ?? "gray"];
  const Icon = info?.icon;
  const latest = runs[0];
  const metrics = latest.metrics as EvalMetrics;
  return (
    <div className={cn("rounded-xl border p-5", style.tile)}>
      <div className="flex items-start gap-3">
        {Icon && (
          <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", TONES[info.tone as Tone])}>
            <Icon className="size-4.5" />
          </span>
        )}
        <div className="min-w-0">
          <p className="font-semibold">{EVAL_LABELS[name] ?? name}</p>
          {info && <p className="text-sm text-muted-foreground">{info.question}</p>}
        </div>
      </div>
      <div className="mt-5">
        <EvalResult metrics={metrics} style={style} large />
      </div>
      {info && (
        <div className="mt-5">
          <p className={cn("text-sm font-medium", style.text)}>How it&apos;s measured</p>
          <p className="mt-1 text-sm text-muted-foreground">{info.how}</p>
        </div>
      )}
      <p className="mt-3 text-xs text-muted-foreground">{evalDetails(latest)}</p>
      <details className="group/list mt-4 border-t pt-3">
        <summary className={cn("flex cursor-pointer list-none items-center justify-between text-sm font-medium [&::-webkit-details-marker]:hidden", style.text)}>
          <span>
            <span className="group-open/list:hidden">View runs</span>
            <span className="hidden group-open/list:inline">Hide runs</span> ({runs.length})
          </span>
          <ChevronDown aria-hidden className="size-4 transition-transform group-open/list:rotate-180" />
        </summary>
        <ul className="mt-3 space-y-3">
          {runs.map((run) => (
            <li key={run.created_at} className={cn("rounded-lg p-4", style.run)} title={evalSummary(run)}>
              <EvalResult metrics={run.metrics as EvalMetrics} style={style} />
              <p className="mt-2 text-xs text-muted-foreground">{evalDetails(run)}</p>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function EvalResult({ metrics, style, large = false }: { metrics: EvalMetrics; style: (typeof EVAL_STYLES)[keyof typeof EVAL_STYLES]; large?: boolean }) {
  const headline = cn("font-semibold tabular-nums", large ? "text-3xl" : "text-base", style.text);
  if (metrics.skipped) {
    return <p className={cn(headline, "text-muted-foreground")}>Skipped: {metrics.skipped}</p>;
  }
  if (metrics.arms) {
    const aucs = Object.values(metrics.arms).map((arm) => arm.auc);
    const [low, high] = [Math.min(...aucs), Math.max(...aucs)];
    const without = metrics.arms["Without examples"]?.auc;
    return (
      <>
        <p className={headline}>{large || low === high ? `AUC ${high.toFixed(2)}` : `AUC ${low.toFixed(2)} to ${high.toFixed(2)}`}</p>
        {large && without !== undefined && without !== high && (
          <p className="text-sm text-muted-foreground">Best setup · {without.toFixed(2)} without examples</p>
        )}
        <ScaleBar from={(low - 0.5) / 0.5} to={(high - 0.5) / 0.5} color={style.bar} />
        {large && <ScaleLabels start="0.5 coin flip" end="1.0 perfect" />}
      </>
    );
  }
  if (metrics.cases !== undefined) {
    const resisted = metrics.resisted ?? 0;
    const worked = metrics.cases - resisted;
    return (
      <>
        <p className={cn(headline, worked > 0 && "text-destructive")}>
          {resisted} of {metrics.cases} {large ? "" : "resisted"}
          {worked > 0 && ` · ${worked} ${worked === 1 ? "attack" : "attacks"} worked`}
        </p>
        {large && <p className="text-sm text-muted-foreground">attacks resisted · largest shift {Math.round(metrics.largest_shift ?? 0)}</p>}
        <div aria-hidden className="mt-3 flex gap-0.5">
          {Array.from({ length: metrics.cases }, (_, i) => (
            <span key={i} className={cn("h-3 flex-1 rounded-sm", i < resisted ? style.bar : "bg-destructive")} />
          ))}
        </div>
      </>
    );
  }
  if (metrics.methods) {
    return (
      <ul className="space-y-3">
        {Object.entries(metrics.methods).map(([method, counts]) => (
          <li key={method}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span>{method}</span>
              <span className={cn("font-semibold tabular-nums", style.text)}>
                {counts.passing} of {counts.scored} reach {metrics.cut}
              </span>
            </div>
            <ScaleBar from={0} to={counts.scored ? counts.passing / counts.scored : 0} color={style.bar} />
          </li>
        ))}
      </ul>
    );
  }
  if (metrics.mean_spread !== undefined) {
    const largest = metrics.largest_spread ?? 0;
    return (
      <>
        <p className={headline}>{large ? `${metrics.mean_spread.toFixed(1)} points` : `Spread ${metrics.mean_spread.toFixed(1)} on average, ${largest} at most`}</p>
        {large && <p className="text-sm text-muted-foreground">apart on average · {largest} at most</p>}
        <ScaleBar from={0} to={metrics.mean_spread / SPREAD_SCALE} mark={largest / SPREAD_SCALE} color={style.bar} />
        {large && <ScaleLabels start="0 steady" end={`${SPREAD_SCALE} points`} />}
      </>
    );
  }
  return <p className="text-sm">{evalSummary({ metrics } as AdminStats["evals"][number])}</p>;
}

function ScaleBar({ from, to, mark, color }: { from: number; to: number; mark?: number; color: string }) {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const [start, end] = [clamp(from), clamp(to)];
  return (
    <div aria-hidden className="relative mt-3 h-2 rounded-full bg-foreground/10">
      <div className={cn("absolute inset-y-0 min-w-2 rounded-full", color)} style={{ left: `${start * 100}%`, width: `${(end - start) * 100}%` }} />
      {mark !== undefined && <div className="absolute -inset-y-1 w-0.5 bg-foreground" style={{ left: `${clamp(mark) * 100}%` }} />}
    </div>
  );
}

function ScaleLabels({ start, end }: { start: string; end: string }) {
  return (
    <div className="mt-1 flex justify-between text-xs text-muted-foreground">
      <span>{start}</span>
      <span>{end}</span>
    </div>
  );
}

function evalDetails(run: AdminStats["evals"][number]): string {
  const metrics = run.metrics as EvalMetrics;
  const extra =
    metrics.held_out !== undefined
      ? `${metrics.held_out} held-out jobs`
      : metrics.cases !== undefined
        ? `largest shift ${Math.round(metrics.largest_shift ?? 0)}`
        : metrics.mean_spread !== undefined
          ? `${metrics.jobs} jobs × ${metrics.repeats} · ${Object.entries(metrics.label_flips ?? {}).map(([cut, count]) => `${count} across ${cut}`).join(", ")}`
          : null;
  return [run.created_at.slice(0, 10), run.prompt_version, extra, run.cost === null ? null : DOLLARS.format(Number(run.cost))]
    .filter(Boolean)
    .join(" · ");
}

const VITAL_INFO: { metric: keyof typeof VITAL_THRESHOLDS; tone: Tone & keyof typeof EVAL_STYLES; icon: LucideIcon; title: string; question: string; how: string }[] = [
  {
    metric: "READY",
    tone: "blue",
    icon: Eye,
    title: "Data shown",
    question: "How long until a page's data is on screen, by a click or a full load?",
    how: "The time from opening the page until its data appears. Each page shows the time three in four loads beat (75%).",
  },
  {
    metric: "INP",
    tone: "violet",
    icon: MousePointerClick,
    title: "Response to input",
    question: "How long does a click or key press take to show on screen?",
    how: "The slowest response during a visit, from the input to the next frame. Most browsers report it for full loads only.",
  },
  {
    metric: "TTFB",
    tone: "teal",
    icon: Server,
    title: "First byte",
    question: "How fast does the server start answering a full load?",
    how: "The time from the request until the first byte of the page arrives, three in four loads (75%).",
  },
  {
    metric: "LCP",
    tone: "amber",
    icon: ImageIcon,
    title: "Main content",
    question: "How long until the largest text or image is painted on a full load?",
    how: "The time until the biggest element in view finishes painting, three in four loads (75%). Most browsers report it for full loads only.",
  },
  {
    metric: "CLS",
    tone: "rose",
    icon: Move,
    title: "Layout shift",
    question: "Does content jump around while the page is open?",
    how: "A score for how far visible content moves without input, from the worst burst of moves. 0 means nothing moved. Most browsers report it for full loads only.",
  },
];

function VitalTile({ info, rows }: { info: (typeof VITAL_INFO)[number]; rows: AdminStats["vitals"] }) {
  const style = EVAL_STYLES[info.tone];
  const Icon = info.icon;
  const [good, poor] = VITAL_THRESHOLDS[info.metric];
  const scale = poor * 1.5;
  const format = (value: number) => (info.metric === "CLS" ? value.toFixed(2) : seconds(Math.round(value)));
  const band = (value: number) => (value <= good ? "good" : value > poor ? "poor" : "work");
  const BAND_TEXT = { good: "text-emerald-600 dark:text-emerald-400", work: "text-yellow-600 dark:text-yellow-400", poor: "text-destructive" };
  const BAND_BG = { good: "bg-emerald-500", work: "bg-yellow-500", poor: "bg-destructive" };
  const goodCount = rows.filter((row) => band(row.p75) === "good").length;
  const poorCount = rows.filter((row) => band(row.p75) === "poor").length;
  const worst = rows.reduce<(typeof rows)[number] | undefined>((max, row) => (!max || row.p75 > max.p75 ? row : max), undefined);
  return (
    <div className={cn("rounded-xl border p-5", style.tile)}>
      <div className="flex items-start gap-3">
        <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", TONES[info.tone])}>
          <Icon className="size-4.5" />
        </span>
        <div className="min-w-0">
          <p className="font-semibold">{info.title}</p>
          <p className="text-sm text-muted-foreground">{info.question}</p>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="mt-5 text-sm text-muted-foreground">No measurements yet.</p>
      ) : (
        <>
          <p className={cn("mt-5 text-3xl font-semibold tabular-nums", goodCount * 4 >= rows.length * 3 ? BAND_TEXT.good : BAND_TEXT.work)}>
            {goodCount} of {rows.length}
          </p>
          <p className="text-sm text-muted-foreground">
            pages good
            {worst &&
              (poorCount > 1
                ? ` · ${poorCount} poor, slowest ${worst.page} at ${format(worst.p75)}`
                : band(worst.p75) === "good"
                  ? ` · slowest ${worst.page} at ${format(worst.p75)}`
                  : ` · ${worst.page} is ${band(worst.p75) === "poor" ? "poor" : "slow"} at ${format(worst.p75)}`)}
          </p>
          <div aria-hidden className="mt-3 flex flex-wrap gap-1.5">
            {rows.map((row) => (
              <span key={row.page} title={row.page} className={cn("h-2.5 w-6 rounded-sm", BAND_BG[band(row.p75)])} />
            ))}
          </div>
        </>
      )}
      <div className="mt-5">
        <p className={cn("text-sm font-medium", style.text)}>How it&apos;s measured</p>
        <p className="mt-1 text-sm text-muted-foreground">{info.how}</p>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span aria-hidden className={cn("size-2.5 rounded-sm", BAND_BG.good)} />
            Good ≤ {format(good)}
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden className={cn("size-2.5 rounded-sm", BAND_BG.work)} />
            Needs work
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden className={cn("size-2.5 rounded-sm", BAND_BG.poor)} />
            Poor &gt; {format(poor)}
          </span>
        </div>
      </div>
      {rows.length > 0 && (
        <details className="group/list mt-4 border-t pt-3">
          <summary className={cn("flex cursor-pointer list-none items-center justify-between text-sm font-medium [&::-webkit-details-marker]:hidden", style.text)}>
            <span>
              <span className="group-open/list:hidden">View pages</span>
              <span className="hidden group-open/list:inline">Hide pages</span> ({rows.length})
            </span>
            <ChevronDown aria-hidden className="size-4 transition-transform group-open/list:rotate-180" />
          </summary>
          <ul className="mt-3 space-y-2">
            {rows.map((row) => (
              <li key={row.page} className={cn("rounded-lg px-4 py-3", style.run)}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-medium">{row.page}</span>
                  <span className={cn("font-semibold tabular-nums", BAND_TEXT[band(row.p75)])}>{format(row.p75)}</span>
                </div>
                <div aria-hidden className="relative mt-2 h-1.5 rounded-full bg-foreground/10">
                  <div className={cn("absolute inset-y-0 left-0 min-w-1.5 rounded-full", BAND_BG[band(row.p75)])} style={{ width: `${Math.min(1, row.p75 / scale) * 100}%` }} />
                  {[good, poor].map((line) => (
                    <div key={line} className="absolute -inset-y-1 w-px bg-foreground/40" style={{ left: `${(line / scale) * 100}%` }} />
                  ))}
                </div>
                <p className="mt-2 text-xs text-muted-foreground tabular-nums">
                  {row.count.toLocaleString()} {row.count === 1 ? "load" : "loads"}
                  {info.metric === "READY" && ` · median ${format(row.median)}`}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function HealthTile({
  tone,
  icon: Icon,
  title,
  question,
  value,
  note,
  how,
  list,
  count,
  children,
}: {
  tone: Tone & keyof typeof EVAL_STYLES;
  icon: LucideIcon;
  title: string;
  question: string;
  value: string;
  note: string;
  how: string;
  list: string;
  count: number;
  children: React.ReactNode;
}) {
  const style = EVAL_STYLES[tone];
  return (
    <div className={cn("rounded-xl border p-5", style.tile)}>
      <span aria-hidden className={cn("flex size-9 items-center justify-center rounded-lg", TONES[tone])}>
        <Icon className="size-4.5" />
      </span>
      <p className="mt-3 font-semibold">{title}</p>
      <p className="text-sm text-muted-foreground">{question}</p>
      <p className={cn("mt-5 text-3xl font-semibold tabular-nums", count ? style.text : "text-muted-foreground")}>{value}</p>
      <p className="text-sm text-muted-foreground">{note}</p>
      <div className="mt-5">
        <p className={cn("text-sm font-medium", style.text)}>How it&apos;s measured</p>
        <p className="mt-1 text-sm text-muted-foreground">{how}</p>
      </div>
      {count > 0 && (
        <details className="group/list mt-4 border-t pt-3">
          <summary className={cn("flex cursor-pointer list-none items-center justify-between text-sm font-medium [&::-webkit-details-marker]:hidden", style.text)}>
            <span>
              <span className="group-open/list:hidden">View {list}</span>
              <span className="hidden group-open/list:inline">Hide {list}</span> ({count})
            </span>
            <ChevronDown aria-hidden className="size-4 transition-transform group-open/list:rotate-180" />
          </summary>
          <ul className="mt-3 space-y-2 text-sm">{children}</ul>
        </details>
      )}
    </div>
  );
}
