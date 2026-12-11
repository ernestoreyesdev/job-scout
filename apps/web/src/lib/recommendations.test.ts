import { describe, expect, it } from "vitest";

import type { GapAnalysis, GapItem, SkillRow } from "@/lib/db";
import { recommendations } from "@/lib/recommendations";

function item(requirement: string, skill: string | null = null): GapItem {
  return { requirement, evidence: "", suggestion: `Talk about ${requirement}.`, skill };
}

function skill(name: string, has: boolean, updatedAt = "2026-12-10T00:00:00Z"): SkillRow {
  return {
    id: name,
    user_id: "u",
    name,
    has,
    detail: null,
    line: has ? `Used ${name}.` : null,
    created_at: updatedAt,
    updated_at: updatedAt,
  };
}

const ANALYZED = "2026-12-11T00:00:00Z";

describe("recommendations", () => {
  it("sorts missing and weak requirements by the user's answers and skips covered ones", () => {
    const analysis: GapAnalysis = {
      covered: [item("Python")],
      weak: [item("Kafka")],
      missing: [item("Kubernetes in production", "Kubernetes"), item("Go"), item("Terraform")],
    };

    const result = recommendations(analysis, [skill("Kubernetes", true), skill("go", false)], ANALYZED);

    expect(result.add.map((added) => added.skill.name)).toEqual(["Kubernetes"]);
    expect(result.ask.map(({ mark, item }) => [mark, item.requirement])).toEqual([
      ["missing", "Terraform"],
      ["weak", "Kafka"],
    ]);
    expect(result.talk.map((gap) => gap.requirement)).toEqual(["Go"]);
    expect([...result.lacking]).toEqual(["Go"]);
  });

  it("lists a skill once when several requirements ask for it", () => {
    const analysis: GapAnalysis = { covered: [], weak: [item("K8s", "Kubernetes")], missing: [item("Kubernetes")] };

    expect(recommendations(analysis, [skill("Kubernetes", true)], ANALYZED).add).toHaveLength(1);
  });

  it("marks skills answered before the analysis ran", () => {
    const analysis: GapAnalysis = { covered: [], weak: [], missing: [item("Linux"), item("Terraform")] };
    const skills = [skill("Linux", true, "2026-12-01T00:00:00Z"), skill("Terraform", true, "2026-12-12T00:00:00Z")];

    expect(recommendations(analysis, skills, ANALYZED).add.map((added) => added.earlier)).toEqual([true, false]);
  });
});
