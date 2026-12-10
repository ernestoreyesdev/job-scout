import type { PostingRow, RejectionPattern } from "@/lib/db/schema";

/** A saved rejection issue a job fits, and what in the job matched it. */
export type RejectionIssueMatch = { pattern: string; matched: string };

/**
 * The first issue whose signals the posting fits: a tool in its tech stack, at least the issue's years of experience,
 * or a word in its title. Tools and words match as whole words, ignoring case and common title abbreviations.
 */
export function matchingIssue(
  posting: Pick<PostingRow, "title" | "tech_stack" | "years_experience">,
  patterns: RejectionPattern[],
): RejectionIssueMatch | null {
  const title = withSenior(posting.title);
  for (const { pattern, signals } of patterns) {
    if (!signals) continue;
    const tool = signals.tools
      .map((name) => posting.tech_stack.find((entry) => wholeWord(name).test(entry)))
      .find(Boolean);
    if (tool) return { pattern, matched: tool };
    if (signals.min_years !== null && posting.years_experience !== null && posting.years_experience >= signals.min_years) {
      return { pattern, matched: `${posting.years_experience}+ years` };
    }
    const word = signals.title_words.find((name) => wholeWord(withSenior(name)).test(title));
    if (word) return { pattern, matched: word };
  }
  return null;
}

function wholeWord(word: string): RegExp {
  return new RegExp(`(?<![\\w+#])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w+#])`, "i");
}

function withSenior(text: string): string {
  return text.replace(/\bsr\b\.?/gi, "Senior");
}
