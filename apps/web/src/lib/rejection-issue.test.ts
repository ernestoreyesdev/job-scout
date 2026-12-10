import { describe, expect, it } from "vitest";

import type { RejectionPattern } from "@/lib/db/schema";
import { matchingIssue } from "@/lib/rejection-issue";

const posting = { title: "Senior Platform Engineer", tech_stack: ["Kubernetes", "Go"], years_experience: 5 };

function issue(pattern: string, signals?: Partial<NonNullable<RejectionPattern["signals"]>>): RejectionPattern {
  return { pattern, jobs: [], suggestion: "", signals: signals && { tools: [], min_years: null, title_words: [], ...signals } };
}

describe("matchingIssue", () => {
  it("matches a tool in the tech stack, ignoring case", () => {
    expect(matchingIssue(posting, [issue("No Kubernetes shown", { tools: ["kubernetes"] })])).toEqual({
      pattern: "No Kubernetes shown",
      matched: "Kubernetes",
    });
  });

  it("matches a tool as a whole word in a stack entry", () => {
    const aws = { ...posting, tech_stack: ["AWS Lambda", "JavaScript"] };
    expect(matchingIssue(aws, [issue("No AWS", { tools: ["aws"] })])?.matched).toBe("AWS Lambda");
    expect(matchingIssue(aws, [issue("No Java", { tools: ["Java"] })])).toBeNull();
    expect(matchingIssue({ ...posting, tech_stack: ["C++", ".NET Core"] }, [issue("C", { tools: [".NET"] })])?.matched).toBe(".NET Core");
    expect(matchingIssue({ ...posting, tech_stack: ["C++"] }, [issue("C", { tools: ["C++"] })])?.matched).toBe("C++");
    expect(matchingIssue({ ...posting, tech_stack: ["C++", "C#"] }, [issue("C", { tools: ["C"] })])).toBeNull();
  });

  it("matches a posting asking for at least the issue's years", () => {
    expect(matchingIssue(posting, [issue("Too few years", { min_years: 5 })])?.matched).toBe("5+ years");
    expect(matchingIssue(posting, [issue("Too few years", { min_years: 6 })])).toBeNull();
    expect(matchingIssue({ ...posting, years_experience: null }, [issue("Too few years", { min_years: 1 })])).toBeNull();
  });

  it("matches a title word only as a whole word", () => {
    expect(matchingIssue(posting, [issue("Too senior", { title_words: ["senior"] })])?.matched).toBe("senior");
    expect(matchingIssue(posting, [issue("Platform", { title_words: ["Plat"] })])).toBeNull();
  });

  it("reads Sr as Senior in titles and title words", () => {
    const sr = { ...posting, title: "Sr. Software Engineer" };
    expect(matchingIssue(sr, [issue("Too senior", { title_words: ["Senior"] })])?.matched).toBe("Senior");
    expect(matchingIssue(posting, [issue("Too senior", { title_words: ["Sr"] })])?.matched).toBe("Sr");
    expect(matchingIssue({ ...posting, title: "Srinagar Engineer" }, [issue("Too senior", { title_words: ["Senior"] })])).toBeNull();
  });

  it("skips issues without signals and returns the first that matches", () => {
    const issues = [issue("Old issue"), issue("No AWS", { tools: ["AWS"] }), issue("Go", { tools: ["Go"] }), issue("K8s", { tools: ["Kubernetes"] })];
    expect(matchingIssue(posting, issues)?.pattern).toBe("Go");
  });
});
