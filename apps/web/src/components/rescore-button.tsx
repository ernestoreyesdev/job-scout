"use client";

import { RefreshCw } from "lucide-react";
import { useState } from "react";

import { rescoreJobs } from "@/app/actions";
import { WORKING_TONE } from "@/components/run-status";
import { Button } from "@/components/ui/button";
import type { RescoreScope } from "@/lib/db";
import { useAction } from "@/lib/use-action";
import { cn } from "@/lib/utils";

/** A card offering to score this page's jobs scored against an older resume or not scored yet. */
export function RescoreButton({ count, scope }: { count: number; scope: RescoreScope }) {
  const [started, setStarted] = useState(false);
  const { run, pending, error } = useAction();

  function rescore() {
    run(() => rescoreJobs(scope), "Could not start.", (result) => setStarted(result.ok));
  }

  const message = error ?? (started ? "Scoring started." : null);

  return (
    <div className={cn("mt-3 flex flex-wrap items-center gap-3 rounded-xl px-4 py-3 text-sm", WORKING_TONE)}>
      <RefreshCw className="size-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">
        {count === 1 ? "1 job was" : `${count} jobs were`} scored with an older resume or not scored yet.
      </p>
      {message && <span className={cn(error ? "text-destructive" : "opacity-80")}>{message}</span>}
      <Button variant="outline" size="sm" className="rounded-full bg-background" onClick={rescore} disabled={pending}>
        {pending ? "Starting…" : "Score with current resume"}
      </Button>
    </div>
  );
}
