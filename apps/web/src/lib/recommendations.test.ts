import { describe, expect, it } from "vitest";

import type { GapAnalysis, GapItem } from "@/lib/db";
import { recommendations } from "@/lib/recommendations";

function item(requirement: string): GapItem {
  return { requirement, evidence: "", suggestion: `Talk about ${requirement}.` };
}

describe("recommendations", () => {
  it("lists missing then weak requirements with their answers and skips covered ones", () => {
    const analysis: GapAnalysis = { covered: [item("Python")], weak: [item("Kafka")], missing: [item("Go"), item("Terraform")] };

    const result = recommendations(analysis, { Go: { level: "lacks", note: null }, Kafka: { level: "has", note: "Ran it at Acme" } });

    expect(result.map(({ mark, item, answer }) => [mark, item.requirement, answer?.level ?? null])).toEqual([
      ["missing", "Go", "lacks"],
      ["missing", "Terraform", null],
      ["weak", "Kafka", "has"],
    ]);
  });

  it("ignores answers whose requirement the analysis no longer lists", () => {
    const analysis: GapAnalysis = { covered: [], weak: [], missing: [item("Kubernetes in production")] };

    expect(recommendations(analysis, { Kubernetes: { level: "has", note: null } })[0].answer).toBeNull();
  });
});
