import { describe, expect, it } from "vitest";

import { requirementMismatches as mismatches, type Requirements } from "@/lib/requirement-mismatch";

const posting = { years_experience: 10, visa_sponsorship: "no", clearance: "Secret" } as const;
const unanswered: Requirements = { years_experience: null, needs_sponsorship: null, has_clearance: null };

function labels(...args: Parameters<typeof mismatches>): string[] {
  return mismatches(...args).map((mismatch) => mismatch.label);
}

describe("requirementMismatches", () => {
  it("flags every requirement the answers don't meet", () => {
    const answers = { years_experience: 8, needs_sponsorship: true, has_clearance: false };

    expect(labels(posting, answers)).toEqual(["Asks for 10+ years", "No visa sponsorship", "Requires Secret clearance"]);
  });

  it("flags any shortfall in years but not a match", () => {
    expect(labels(posting, { ...unanswered, years_experience: 9 })).toEqual(["Asks for 10+ years"]);
    expect(labels(posting, { ...unanswered, years_experience: 10 })).toEqual([]);
  });

  it("flags nothing for questions left unanswered", () => {
    expect(labels(posting, unanswered)).toEqual([]);
  });

  it("flags nothing a posting doesn't state or that the answers allow", () => {
    const silent = { years_experience: null, visa_sponsorship: null, clearance: null };
    const sponsors = { years_experience: 3, visa_sponsorship: "yes", clearance: "Secret" } as const;
    const answers = { years_experience: 2, needs_sponsorship: true, has_clearance: true };

    expect(labels(silent, answers)).toEqual([]);
    expect(labels(sponsors, answers)).toEqual(["Asks for 3+ years"]);
    expect(labels(posting, { ...answers, years_experience: 12, needs_sponsorship: false })).toEqual([]);
  });
});
