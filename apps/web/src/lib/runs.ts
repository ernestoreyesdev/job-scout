import { WORKPLACE_LABELS, type RunSummary, type RescoreScope, type SearchRuleInput, type WorkplaceTypeRow } from "@/lib/db";

/** One-line description of what a run did: the search rule, the re-score or the import. */
export function describeRun(run: RunSummary): { title: string; detail: string } {
  if (run.kind === "rescore") {
    if ((run.input as { application_id?: string | null }).application_id) return { title: "Score the added job", detail: "" };
    return { title: `Score ${rescoreScope(run) === "jobs" ? "Jobs" : "Tracker jobs"} with current resume`, detail: "" };
  }
  if (run.kind === "import") {
    const entries = (run.input as { entries?: string[] }).entries ?? [];
    return { title: "Import companies", detail: ` (${entries.length} ${entries.length === 1 ? "entry" : "entries"})` };
  }
  const { title, detail } = describeSearch(run.input as Partial<SearchRuleInput>);
  return { title, detail: detail && ` · ${detail}` };
}

/** "Hybrid", "Hybrid or remote", "On-site, hybrid or remote". */
function workplaces(types: WorkplaceTypeRow[]): string {
  const labels = types.map((type, i) => (i ? WORKPLACE_LABELS[type].toLowerCase() : WORKPLACE_LABELS[type]));
  return labels.length > 1 ? `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}` : labels[0];
}

/** The page a rescore run scores; runs from before rescores were per page count as the Tracker's. */
export function rescoreScope(run: RunSummary): RescoreScope {
  return (run.input as { scope?: RescoreScope }).scope ?? "tracker";
}

/** Whether two search inputs, both read back from jsonb columns so their keys come in the same order, are one search. */
export function sameRule(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A search rule's company or all companies, and its keywords and filters joined by " · ". */
export function describeSearch(input: Partial<SearchRuleInput>): { title: string; detail: string } {
  const parts = [
    input.keywords?.join(", "),
    input.workplace_types?.length ? workplaces(input.workplace_types) : null,
    input.location,
    input.exclude?.length ? `excluding ${input.exclude.join(", ")}` : null,
    input.posted_within_days
      ? `posted in the last ${input.posted_within_days === 1 ? "day" : `${input.posted_within_days} days`}`
      : null,
    input.limit !== undefined ? `up to ${input.limit} ${input.limit === 1 ? "job" : "jobs"}` : null,
    input.score && input.min_score ? `score ${input.min_score}+` : null,
  ].filter(Boolean);
  return { title: input.company || "All companies", detail: parts.join(" · ") };
}

/** Longest title `errorTitle` gives an error it doesn't recognize. */
const ERROR_TITLE_LENGTH = 80;

/** A short title for a failed run's error and code: known failures by name, others by their first line. */
export function errorTitle(error: string, code: string | null): string {
  if (code === "timed_out") return "Run timed out";
  if (code === "company_not_found") return "Company not found";
  if (/\b401\b|authentication_error|invalid x-api-key/i.test(error)) return "Anthropic key rejected";
  if (/57014|statement timeout/i.test(error)) return "Database query timed out";
  if (/could not load model/i.test(error)) return "Embedding model didn't load";
  const line = error.split("\n")[0].trim() || "No error message";
  return line.length > ERROR_TITLE_LENGTH ? `${line.slice(0, ERROR_TITLE_LENGTH - 1)}…` : line;
}
