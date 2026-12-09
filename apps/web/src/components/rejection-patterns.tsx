"use client";

import { ChevronDown, Search } from "lucide-react";
import { useState } from "react";

import { findRejectionPatterns } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { MIN_PATTERN_REJECTIONS, type RejectionPattern, type RejectionPatterns as Patterns } from "@/lib/db";
import { ISO_DAY } from "@/lib/format";
import { useAction } from "@/lib/use-action";
import { cn } from "@/lib/utils";

/** Themes last found across the user's rejected jobs, with a button to look again. */
export function RejectionPatterns({ found, rejected }: { found: { patterns: Patterns; at: string } | null; rejected: number }) {
  const { run, pending, error } = useAction();
  const enough = rejected >= MIN_PATTERN_REJECTIONS;

  return (
    <div className="space-y-3">
      {found && !found.patterns.patterns.length && (
        <p className="text-sm text-muted-foreground">No theme was shared by {MIN_PATTERN_REJECTIONS} or more rejected jobs.</p>
      )}
      {found && found.patterns.patterns.length > 0 && (
        <ul className="space-y-2">
          {found.patterns.patterns.map((pattern) => (
            <PatternCard key={pattern.pattern} pattern={pattern} />
          ))}
        </ul>
      )}
      {!enough && (
        <p className="text-sm text-muted-foreground">
          Mark at least {MIN_PATTERN_REJECTIONS} jobs rejected to look for patterns. {rejected} so far.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={pending || !enough}
          onClick={() => run(findRejectionPatterns, "Could not look for patterns.")}
        >
          <Search />
          {pending ? "Looking…" : found ? "Look again" : "Look for patterns"}
        </Button>
        {found && <p className="text-xs text-muted-foreground">Last looked {ISO_DAY.format(new Date(found.at))}</p>}
      </div>
      <p className="text-xs text-muted-foreground">
        Suggested by comparing rejected jobs with the ones that reached an interview. Employers rarely say why.
      </p>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

/** One theme with its suggestion in a green panel and its jobs behind a toggle, repeated names merged with a count. */
function PatternCard({ pattern }: { pattern: RejectionPattern }) {
  const [open, setOpen] = useState(false);
  const counts = new Map<string, number>();
  for (const job of pattern.jobs) counts.set(job, (counts.get(job) ?? 0) + 1);

  return (
    <li className="rounded-md border bg-card px-3 py-2.5 text-sm">
      <p className="font-medium">{pattern.pattern}</p>
      <p className="mt-2 rounded-md bg-emerald-500/10 px-2.5 py-1.5 text-[13px]">
        <span className="font-medium text-emerald-800 dark:text-emerald-300">Try: </span>
        {pattern.suggestion}
      </p>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="mt-2 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      >
        {pattern.jobs.length} jobs
        <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && (
        <ul className="mt-1 space-y-0.5 text-[13px] text-muted-foreground">
          {[...counts].map(([job, count]) => (
            <li key={job}>
              {job}
              {count > 1 && <span className="ml-1 tabular-nums">×{count}</span>}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
