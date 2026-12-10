import type { PostingRow, ProfileRow } from "@/lib/db/schema";

/** The user's own answers to the requirements postings state; null when not given. */
export type Requirements = Pick<ProfileRow, "years_experience" | "needs_sponsorship" | "has_clearance">;

/** A posting requirement the user's answers don't meet: the posting field it comes from and its label. */
export type RequirementMismatch = { field: "years_experience" | "visa_sponsorship" | "clearance"; label: string };

/**
 * Each requirement a posting states that the user's answers don't meet: more years than they have, no
 * visa sponsorship when they need it, or a security clearance when they hold none. Unanswered questions and
 * requirements the posting doesn't state never mismatch.
 */
export function requirementMismatches(
  posting: Pick<PostingRow, "years_experience" | "visa_sponsorship" | "clearance">,
  requirements: Requirements,
): RequirementMismatch[] {
  const mismatches: RequirementMismatch[] = [];
  if (posting.years_experience !== null && requirements.years_experience !== null && posting.years_experience > requirements.years_experience) {
    mismatches.push({ field: "years_experience", label: `Asks for ${posting.years_experience}+ years` });
  }
  if (posting.visa_sponsorship === "no" && requirements.needs_sponsorship === true) {
    mismatches.push({ field: "visa_sponsorship", label: "No visa sponsorship" });
  }
  if (posting.clearance && requirements.has_clearance === false) {
    mismatches.push({ field: "clearance", label: `Requires ${posting.clearance} clearance` });
  }
  return mismatches;
}
