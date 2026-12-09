import type { PostingRow, RejectionPattern } from "@/lib/db/schema";

/** A saved rejection issue a job fits, and what in the job matched it. */
export type RejectionIssueMatch = { pattern: string; matched: string };

/**
 * The first issue whose signals the posting fits, ignoring case: a tool in its tech stack, at least the issue's years
 * of experience, or a title word as a whole word in its title. Issues without signals never match.
 */
export function matchingIssue(
  posting: Pick<PostingRow, "title" | "tech_stack" | "years_experience">,
  patterns: RejectionPattern[],
): RejectionIssueMatch | null {
  const stack = new Map(posting.tech_stack.map((tool) => [tool.toLowerCase(), tool]));
  for (const { pattern, signals } of patterns) {
    if (!signals) continue;
    const tool = signals.tools.map((name) => stack.get(name.toLowerCase())).find(Boolean);
    if (tool) return { pattern, matched: tool };
    if (signals.min_years !== null && posting.years_experience !== null && posting.years_experience >= signals.min_years) {
      return { pattern, matched: `${posting.years_experience}+ years` };
    }
    const word = signals.title_words.find((name) => new RegExp(`\\b${escaped(name)}\\b`, "i").test(posting.title));
    if (word) return { pattern, matched: word };
  }
  return null;
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
