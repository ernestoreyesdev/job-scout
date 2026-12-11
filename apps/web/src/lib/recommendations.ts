import type { GapAnalysis, GapItem, SkillRow } from "@/lib/db";

export type GapMark = "missing" | "weak";

/**
 * What a job's gap analysis leaves the user to act on: resume lines for skills they have, requirements still to
 * answer, and how to talk about the ones they don't have. `lacking` holds the requirements they said they don't have.
 */
export type Recommendations = {
  add: { skill: SkillRow; earlier: boolean }[];
  ask: { mark: GapMark; item: GapItem }[];
  talk: GapItem[];
  lacking: Set<string>;
};

/**
 * Sorts the missing and weak requirements by the user's answers. A requirement matches the skill the analysis named
 * for it, else a skill with the same name, case ignored. `earlier` marks a skill answered before this analysis ran.
 */
export function recommendations(analysis: GapAnalysis, skills: SkillRow[], analyzedAt: string | null): Recommendations {
  const byName = new Map(skills.map((skill) => [skill.name.toLowerCase(), skill]));
  const result: Recommendations = { add: [], ask: [], talk: [], lacking: new Set() };
  const added = new Set<string>();
  for (const mark of ["missing", "weak"] as const) {
    for (const item of analysis[mark]) {
      const skill = byName.get((item.skill ?? "").toLowerCase()) ?? byName.get(item.requirement.toLowerCase());
      if (!skill) {
        result.ask.push({ mark, item });
      } else if (!skill.has) {
        result.talk.push(item);
        result.lacking.add(item.requirement);
      } else if (!added.has(skill.id)) {
        added.add(skill.id);
        result.add.push({ skill, earlier: analyzedAt !== null && new Date(skill.updated_at) < new Date(analyzedAt) });
      }
    }
  }
  return result;
}
