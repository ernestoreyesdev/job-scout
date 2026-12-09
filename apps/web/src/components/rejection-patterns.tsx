"use client";

import { Search } from "lucide-react";

import { findRejectionPatterns } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { MIN_PATTERN_REJECTIONS, type RejectionPatterns as Patterns } from "@/lib/db";
import { ISO_DAY } from "@/lib/format";
import { useAction } from "@/lib/use-action";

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
            <li key={pattern.pattern} className="rounded-md border bg-card px-3 py-2.5 text-sm">
              <p className="font-medium">{pattern.pattern}</p>
              <p className="mt-1 text-[13px] text-muted-foreground">{pattern.jobs.join(", ")}</p>
              <p className="mt-1.5 text-[13px]">
                <span className="font-medium text-emerald-800 dark:text-emerald-300">Try: </span>
                {pattern.suggestion}
              </p>
            </li>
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
