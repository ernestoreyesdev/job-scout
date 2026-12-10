"use client";

import { useState } from "react";

import { saveRequirements } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MAX_YEARS_EXPERIENCE } from "@/lib/db";
import type { Requirements } from "@/lib/requirement-mismatch";
import { useAction } from "@/lib/use-action";

const SELECT = "h-9 w-full rounded-lg border border-input bg-transparent px-2 text-sm shadow-xs";

/** The user's answers to posting requirements; each can be left unanswered. The form remounts when saved answers change. */
export function RequirementsForm({ requirements }: { requirements: Requirements }) {
  const { run, pending, error } = useAction();
  const [saved, setSaved] = useState(false);

  function save(formData: FormData) {
    setSaved(false);
    run(() => saveRequirements(formData), "Could not save the answers.", (result) => setSaved(result.ok));
  }

  return (
    <form
      key={[requirements.years_experience, requirements.needs_sponsorship, requirements.has_clearance].join()}
      action={save}
      onChange={() => setSaved(false)}
      className="space-y-4"
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="grid gap-1.5">
          <Label htmlFor="years_experience">Years of experience</Label>
          <Input
            id="years_experience"
            name="years_experience"
            type="number"
            min={0}
            max={MAX_YEARS_EXPERIENCE}
            defaultValue={requirements.years_experience ?? ""}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="needs_sponsorship">Needs visa sponsorship</Label>
          <select id="needs_sponsorship" name="needs_sponsorship" defaultValue={answer(requirements.needs_sponsorship)} className={SELECT}>
            <option value="">Not answered</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="has_clearance">Holds a security clearance</Label>
          <select id="has_clearance" name="has_clearance" defaultValue={answer(requirements.has_clearance)} className={SELECT}>
            <option value="">Not answered</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </div>
      </div>
      <div className="flex items-center justify-end gap-3">
        {saved && <span className="text-sm text-muted-foreground">Saved.</span>}
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </form>
  );
}

function answer(value: boolean | null): string {
  return value === null ? "" : value ? "yes" : "no";
}
