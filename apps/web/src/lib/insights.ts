import {
  DAY_MS,
  FUNNEL_STAGES,
  POSSIBLE_FIT_SCORE,
  RECENT_POSTING_DAYS,
  STRONG_FIT_SCORE,
  type AgentRunRow,
  type ApplicationRow,
  type ApplicationStatusRow,
  type FitLabelRow,
  type JobSourceRow,
  type RunUsage,
} from "@/lib/db";

/** Score cuts the accuracy table reports; DEFAULT_CUT is highlighted. */
export const SCORE_CUTS = [POSSIBLE_FIT_SCORE, 60, STRONG_FIT_SCORE, 80] as const;
export const DEFAULT_CUT = STRONG_FIT_SCORE;
/** Each job's furthest funnel stage, worked out once however many groupings read it. */
const FURTHEST = new WeakMap<FunnelJob, number>();
/** Marked jobs needed before precision and recall mean much. */
export const MIN_LABELED = 30;
/** The model whose prices the agent saves run costs at. */
export const PRICED_MODEL = "Claude Haiku 5.5";

export type ScoredJob = Pick<ApplicationRow, "fit_score" | "fit_label" | "status"> & { source: JobSourceRow };

export type LabeledScore = Pick<ApplicationRow, "fit_score" | "fit_label">;

export type CutAccuracy = {
  cut: number;
  precision: number | null;
  recall: number | null;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
};

/**
 * Precision and recall of "score at or above the cut means a good fit" against the jobs the user marked.
 * Precision is null when no marked job reaches the cut, recall when none is marked good.
 */
export function accuracyByCut(jobs: LabeledScore[]): CutAccuracy[] {
  const marked = jobs.filter((job): job is LabeledScore & { fit_score: number; fit_label: FitLabelRow } =>
    job.fit_label !== null && job.fit_score !== null,
  );
  return SCORE_CUTS.map((cut) => {
    const truePositives = marked.filter((job) => job.fit_score >= cut && job.fit_label === "good").length;
    const falsePositives = marked.filter((job) => job.fit_score >= cut && job.fit_label === "bad").length;
    const falseNegatives = marked.filter((job) => job.fit_score < cut && job.fit_label === "good").length;
    return {
      cut,
      precision: truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
      recall: truePositives + falseNegatives ? truePositives / (truePositives + falseNegatives) : null,
      truePositives,
      falsePositives,
      falseNegatives,
    };
  });
}

export type SourceStats = {
  source: JobSourceRow;
  scored: number;
  averageScore: number | null;
  good: number;
  bad: number;
  pastNew: number;
};

/** Scored jobs per source, with their average score, thumbs and how many moved past "new"; busiest first. */
export function statsBySource(jobs: ScoredJob[]): SourceStats[] {
  const groups = new Map<JobSourceRow, ScoredJob[]>();
  for (const job of jobs) {
    const group = groups.get(job.source) ?? [];
    group.push(job);
    groups.set(job.source, group);
  }
  return [...groups.entries()]
    .map(([source, group]) => {
      const scores = group.map((job) => job.fit_score).filter((score): score is number => score !== null);
      return {
        source,
        scored: group.length,
        averageScore: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
        good: group.filter((job) => job.fit_label === "good").length,
        bad: group.filter((job) => job.fit_label === "bad").length,
        pastNew: group.filter((job) => job.status !== "new").length,
      };
    })
    .sort((a, b) => b.scored - a.scored);
}

/** Dollar cost the agent saved with a run's token counts, 0 when it has none. */
export function runCost(usage: Pick<RunUsage, "cost"> | null): number {
  return usage?.cost ?? 0;
}

export type CostSummary = { total: number; perSearch: number | null; thisMonth: number };

/** Spend across the given runs, the average per finished search, and the spend since the start of this month. */
export function summarizeCosts(
  runs: Pick<AgentRunRow, "kind" | "status" | "usage" | "created_at">[],
  now = new Date(),
): CostSummary {
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const searches = runs.filter((run) => run.kind === "search" && run.status === "done");
  const total = runs.reduce((sum, run) => sum + runCost(run.usage), 0);
  return {
    total,
    perSearch: searches.length ? searches.reduce((sum, run) => sum + runCost(run.usage), 0) / searches.length : null,
    thisMonth: runs.filter((run) => new Date(run.created_at) >= monthStart).reduce((sum, run) => sum + runCost(run.usage), 0),
  };
}

/** A job past "new" with every status it has had, its source and who added it. */
export type FunnelJob = {
  statuses: ApplicationStatusRow[];
  source: JobSourceRow;
  addedBy: ApplicationRow["added_by"];
  fitScore: number | null;
  postedAt: string | null;
  appliedAt: string | null;
  rejectedAt: string | null;
};

export type FunnelRow = {
  label: string;
  reached: Record<(typeof FUNNEL_STAGES)[number], number>;
  rejected: number;
  interviewing: number;
  offers: number;
  responseRate: number | null;
};

/** The furthest funnel stage a job reached, as an index into FUNNEL_STAGES, or -1 when it was never applied to. */
function furthestStage(job: FunnelJob): number {
  let stage = FURTHEST.get(job);
  if (stage === undefined) {
    stage = Math.max(-1, ...job.statuses.map((status) => FUNNEL_STAGES.indexOf(status as (typeof FUNNEL_STAGES)[number])));
    FURTHEST.set(job, stage);
  }
  return stage;
}

/**
 * How many jobs reached each stage, overall and grouped by `group`. Reaching a stage counts every stage before it,
 * so a job that reached an offer also counts as applied and interviewing. The response rate is interviewing or further over
 * applied. Rejected counts applied jobs whose current status, the first of their statuses, is rejected; interviewing
 * and offers count the jobs that aren't rejected whose furthest stage is an interview or an offer. Groups with no
 * applications are left out.
 */
export function funnel(jobs: FunnelJob[], group?: (job: FunnelJob) => string): FunnelRow[] {
  const groups = new Map<string, FunnelJob[]>();
  for (const job of jobs) {
    const label = group ? group(job) : "All";
    const members = groups.get(label) ?? [];
    members.push(job);
    groups.set(label, members);
  }
  return [...groups.entries()]
    .map(([label, members]) => {
      const furthest = members.map(furthestStage);
      const reached = Object.fromEntries(
        FUNNEL_STAGES.map((stage, index) => [stage, furthest.filter((value) => value >= index).length]),
      ) as FunnelRow["reached"];
      const rejected = members.filter((job, index) => furthest[index] >= 0 && job.statuses[0] === "rejected").length;
      const open = furthest.filter((_, index) => members[index].statuses[0] !== "rejected");
      return {
        label,
        reached,
        rejected,
        interviewing: open.filter((stage) => stage === 1).length,
        offers: open.filter((stage) => stage >= 2).length,
        responseRate: reached.applied ? reached.interviewing / reached.applied : null,
      };
    })
    .filter((row) => row.reached.applied > 0)
    .sort((a, b) => b.reached.applied - a.reached.applied);
}

export type RejectionStats = {
  rejected: number;
  beforeInterview: number;
  afterInterview: number;
  medianDays: number | null;
  averageScoreRejected: number | null;
  averageScoreProgressed: number | null;
};

/**
 * Rejected applications, counted as in `funnel`, beside the ones that reached an interview and aren't rejected: how many
 * were rejected before or after interviewing, the median days from applying to the rejection, and each group's average fit
 * score.
 */
export function rejectionStats(jobs: FunnelJob[]): RejectionStats {
  const rejected = jobs.filter((job) => furthestStage(job) >= 0 && job.statuses[0] === "rejected");
  const progressed = jobs.filter((job) => furthestStage(job) >= 1 && job.statuses[0] !== "rejected");
  const days = rejected
    .filter((job) => job.appliedAt && job.rejectedAt)
    .map((job) => Math.max(0, Math.floor((Date.parse(job.rejectedAt!) - Date.parse(job.appliedAt!)) / DAY_MS)));
  const afterInterview = rejected.filter((job) => furthestStage(job) >= 1).length;
  return {
    rejected: rejected.length,
    beforeInterview: rejected.length - afterInterview,
    afterInterview,
    medianDays: median(days),
    averageScoreRejected: average(rejected.map((job) => job.fitScore)),
    averageScoreProgressed: average(progressed.map((job) => job.fitScore)),
  };
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The mean of the values that aren't null, or null when none are. */
function average(values: (number | null)[]): number | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length ? present.reduce((sum, value) => sum + value, 0) / present.length : null;
}

/** Fit bands for outcomes, in display order, named as on job cards. */
export const FIT_BANDS = [
  `Strong fit (${STRONG_FIT_SCORE}+)`,
  `Possible fit (${POSSIBLE_FIT_SCORE}-${STRONG_FIT_SCORE - 1})`,
  `Weak fit (under ${POSSIBLE_FIT_SCORE})`,
  "Not scored",
];

/** Posting ages at the time of applying, in display order. */
export const POSTING_AGE_BANDS = [
  `Within ${RECENT_POSTING_DAYS} days`,
  `${RECENT_POSTING_DAYS}-14 days`,
  "14+ days",
  "Unknown",
];

/** The fit band of a job's score. */
export function fitBand(job: FunnelJob): string {
  if (job.fitScore === null) return FIT_BANDS[3];
  return FIT_BANDS[job.fitScore >= STRONG_FIT_SCORE ? 0 : job.fitScore >= POSSIBLE_FIT_SCORE ? 1 : 2];
}

/** How old a job's posting was when it was applied to; unknown without both dates or when it was posted after. */
export function postingAgeBand(job: FunnelJob): string {
  if (!job.postedAt || !job.appliedAt) return POSTING_AGE_BANDS[3];
  const days = (Date.parse(job.appliedAt) - Date.parse(job.postedAt)) / DAY_MS;
  if (days < 0) return POSTING_AGE_BANDS[3];
  return POSTING_AGE_BANDS[days < RECENT_POSTING_DAYS ? 0 : days < 14 ? 1 : 2];
}

/** Funnel rows in the order of `bands`. */
export function inBandOrder(rows: FunnelRow[], bands: readonly string[]): FunnelRow[] {
  return [...rows].sort((a, b) => bands.indexOf(a.label) - bands.indexOf(b.label));
}

/** Applications still at applied, and how many of them were sent less than `days` days before `now`. */
export function waitingForAnswer(jobs: FunnelJob[], days = 14, now = new Date()): { waiting: number; recent: number } {
  const waiting = jobs.filter((job) => furthestStage(job) === 0 && job.statuses[0] === "applied");
  const recent = waiting.filter((job) => job.appliedAt && now.getTime() - Date.parse(job.appliedAt) < days * DAY_MS);
  return { waiting: waiting.length, recent: recent.length };
}
