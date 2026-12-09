import { describe, expect, it } from "vitest";

import { accuracyByCut, funnel, rejectionStats, runCost, statsBySource, summarizeCosts } from "@/lib/insights";

describe("accuracyByCut", () => {
  it("counts each marked job against every cut and skips unmarked or unscored ones", () => {
    const rows = accuracyByCut([
      { fit_score: 85, fit_label: "good" },
      { fit_score: 72, fit_label: "good" },
      { fit_score: 65, fit_label: "bad" },
      { fit_score: 40, fit_label: "good" },
      { fit_score: 90, fit_label: null },
      { fit_score: null, fit_label: "bad" },
    ]);

    const at70 = rows.find((row) => row.cut === 70)!;
    expect(at70).toMatchObject({ truePositives: 2, falsePositives: 0, falseNegatives: 1, precision: 1, recall: 2 / 3 });
    const at50 = rows.find((row) => row.cut === 50)!;
    expect(at50.precision).toBeCloseTo(2 / 3);
  });

  it("has no precision when nothing reaches the cut", () => {
    expect(accuracyByCut([{ fit_score: 40, fit_label: "bad" }]).find((row) => row.cut === 80)!.precision).toBeNull();
  });
});

describe("statsBySource", () => {
  it("groups by source, busiest first", () => {
    const stats = statsBySource([
      { source: "lever", fit_score: 60, fit_label: "good", status: "saved" },
      { source: "greenhouse", fit_score: 80, fit_label: null, status: "new" },
      { source: "greenhouse", fit_score: null, fit_label: "bad", status: "new" },
    ]);

    expect(stats.map((row) => row.source)).toEqual(["greenhouse", "lever"]);
    expect(stats[0]).toMatchObject({ scored: 2, averageScore: 80, good: 0, bad: 1, pastNew: 0 });
    expect(stats[1]).toMatchObject({ scored: 1, good: 1, pastNew: 1 });
  });
});

describe("costs", () => {
  const usage = {
    input_tokens: 1_000_000,
    output_tokens: 1_000_000,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    web_search_requests: 2,
    cost: 0.62,
  };

  it("reads the cost saved with a run, or 0 without one", () => {
    expect(runCost(usage)).toBe(0.62);
    expect(runCost({})).toBe(0);
    expect(runCost(null)).toBe(0);
  });

  it("averages finished searches and sums this month", () => {
    const summary = summarizeCosts(
      [
        { kind: "search", status: "done", usage, created_at: "2026-11-05T00:00:00Z" },
        { kind: "search", status: "failed", usage, created_at: "2026-10-20T00:00:00Z" },
        { kind: "rescore", status: "done", usage, created_at: "2026-11-06T00:00:00Z" },
      ],
      new Date("2026-11-10T12:00:00"),
    );

    expect(summary.perSearch).toBeCloseTo(0.62);
    expect(summary.thisMonth).toBeCloseTo(1.24);
  });
});

const NO_OUTCOME = { fitScore: null, appliedAt: null, rejectedAt: null };

describe("funnel", () => {
  it("counts every stage up to the furthest one reached", () => {
    const [row] = funnel([
      { statuses: ["new", "applied", "interviewing", "rejected"], source: "lever", resume: "a", addedBy: "search", ...NO_OUTCOME },
      { statuses: ["applied"], source: "lever", resume: "a", addedBy: "search", ...NO_OUTCOME },
      { statuses: ["saved"], source: "lever", resume: "a", addedBy: "search", ...NO_OUTCOME },
    ]);

    expect(row.reached).toEqual({ applied: 2, interviewing: 1, offer: 0 });
    expect(row.responseRate).toBe(0.5);
  });

  it("counts applied jobs rejected now, not ones moved on after a rejection", () => {
    const [row] = funnel([
      { statuses: ["rejected", "interviewing", "applied"], source: "lever", resume: "a", addedBy: "search", ...NO_OUTCOME },
      { statuses: ["interviewing", "rejected", "applied"], source: "lever", resume: "a", addedBy: "search", ...NO_OUTCOME },
      { statuses: ["applied"], source: "lever", resume: "a", addedBy: "search", ...NO_OUTCOME },
    ]);

    expect(row.rejected).toBe(1);
  });

  it("leaves out groups with no applications", () => {
    const rows = funnel(
      [
        { statuses: ["applied"], source: "lever", resume: "a", addedBy: "search", ...NO_OUTCOME },
        { statuses: ["saved"], source: "ashby", resume: "a", addedBy: "search", ...NO_OUTCOME },
      ],
      (job) => job.source,
    );

    expect(rows.map((row) => row.label)).toEqual(["lever"]);
  });

  it("groups jobs by who added them", () => {
    const rows = funnel(
      [
        { statuses: ["applied", "interviewing"], source: "ashby", resume: "a", addedBy: "user", ...NO_OUTCOME },
        { statuses: ["applied"], source: "manual", resume: "a", addedBy: "user", ...NO_OUTCOME },
        { statuses: ["applied"], source: "lever", resume: "a", addedBy: "search", ...NO_OUTCOME },
      ],
      (job) => job.addedBy,
    );

    expect(rows.map((row) => [row.label, row.reached.applied, row.responseRate])).toEqual([
      ["user", 2, 0.5],
      ["search", 1, 0],
    ]);
  });
});

describe("rejectionStats", () => {
  const base = { source: "lever", resume: "a", addedBy: "search" } as const;

  it("compares rejected jobs with the ones that reached an interview", () => {
    const stats = rejectionStats([
      {
        ...base,
        statuses: ["rejected", "applied"],
        fitScore: 60,
        appliedAt: "2026-11-01T09:00:00Z",
        rejectedAt: "2026-11-04T10:00:00Z",
      },
      {
        ...base,
        statuses: ["rejected", "interviewing", "applied"],
        fitScore: 80,
        appliedAt: "2026-11-01T09:00:00Z",
        rejectedAt: "2026-11-21T09:00:00Z",
      },
      { ...base, statuses: ["interviewing", "applied"], fitScore: 90, appliedAt: null, rejectedAt: null },
      { ...base, statuses: ["rejected"], fitScore: 10, appliedAt: null, rejectedAt: null },
    ]);

    expect(stats).toEqual({
      rejected: 2,
      beforeInterview: 1,
      afterInterview: 1,
      medianDays: 11.5,
      averageScoreRejected: 70,
      averageScoreProgressed: 90,
    });
  });

  it("has no medians or averages without rejected jobs", () => {
    const stats = rejectionStats([]);

    expect([stats.rejected, stats.medianDays, stats.averageScoreRejected]).toEqual([0, null, null]);
  });
});
