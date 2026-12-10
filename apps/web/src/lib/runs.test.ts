import { describe, expect, it } from "vitest";

import type { AgentRunRow } from "@/lib/db";
import { describeRun, errorTitle } from "@/lib/runs";

function run(kind: string, input: Record<string, unknown>): AgentRunRow {
  return {
    id: "run-1",
    user_id: "user-1",
    kind,
    input,
    status: "done",
    error: null,
    error_code: null,
    progress: null,
    usage: null,
    timings: null,
    jobs_added: null,
    created_at: "2026-11-11T00:00:00Z",
    updated_at: "2026-11-11T00:00:00Z",
    finished_at: null,
  };
}

describe("describeRun", () => {
  it("spells out a search's rule in plain words", () => {
    const { title, detail } = describeRun(
      run("search", {
        keywords: ["software engineer", "ai engineer"],
        workplace_types: ["onsite", "hybrid", "remote"],
        location: "Tampa",
        limit: 10,
        score: true,
        min_score: 70,
      }),
    );

    expect(title).toBe("All companies");
    expect(detail).toBe(" · software engineer, ai engineer · On-site, hybrid or remote · Tampa · up to 10 jobs · score 70+");
  });

  it("names the company and one job", () => {
    expect(describeRun(run("search", { keywords: ["engineer"], company: "Acme", limit: 1 }))).toEqual({
      title: "Acme",
      detail: " · engineer · up to 1 job",
    });
  });

  it("describes re-scores and imports", () => {
    expect(describeRun(run("rescore", {})).title).toBe("Score Tracker jobs with current resume");
    expect(describeRun(run("rescore", { scope: "jobs" })).title).toBe("Score Jobs with current resume");
    expect(describeRun(run("import", { entries: ["a", "b"] }))).toEqual({ title: "Import companies", detail: " (2 entries)" });
  });
});

describe("errorTitle", () => {
  it("names known failures", () => {
    const rejected = "AuthenticationError: Error code: 401 - {'type': 'error', 'error': {'type': 'authentication_error'}}";
    const timeout = `Server error '500' for url '.../rpc/rank_postings' {"code":"57014","message":"canceling statement due to statement timeout"}`;

    expect(errorTitle(rejected, null)).toBe("Anthropic key rejected");
    expect(errorTitle(timeout, null)).toBe("Database query timed out");
    expect(errorTitle("Could not load model BAAI/bge-small-en-v1.5 from any source.", null)).toBe("Embedding model didn't load");
    expect(errorTitle("Stopped", "timed_out")).toBe("Run timed out");
  });

  it("shows the first line of other errors, cut short", () => {
    expect(errorTitle("Board list changed\nmore detail", null)).toBe("Board list changed");
    expect(errorTitle("x".repeat(100), null)).toBe(`${"x".repeat(79)}…`);
    expect(errorTitle("", null)).toBe("No error message");
  });
});
