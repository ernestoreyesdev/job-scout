import type { GapAnalysis, GapAnswer, GapItem } from "@/lib/db";

export type GapMark = "missing" | "weak";

/** One missing or weak requirement of a job with the user's answer on it, null until they give one. */
export type Recommendation = { mark: GapMark; item: GapItem; answer: GapAnswer | null };

/** A job's missing requirements, then its weak ones, each with the user's answer keyed by its requirement. */
export function recommendations(analysis: GapAnalysis, answers: Record<string, GapAnswer>): Recommendation[] {
  return (["missing", "weak"] as const).flatMap((mark) =>
    analysis[mark].map((item) => ({ mark, item, answer: answers[item.requirement] ?? null })),
  );
}
