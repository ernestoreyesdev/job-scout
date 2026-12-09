"use client";

import { Eye, EyeOff, Pencil } from "lucide-react";
import { useState } from "react";

import { renameCompany, setCompanyHidden } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { MAX_FIELD_LENGTH, isSkippedKind, type DirectoryCompany } from "@/lib/db";
import { useAction } from "@/lib/use-action";
import { cn } from "@/lib/utils";

/**
 * One directory company with a toggle that hides it from, or returns it to, this user's searches. Staffing agencies
 * are never searched, so they have no toggle. Admins can rename it in place.
 */
export function CompanyRow({ company, checked, admin }: { company: DirectoryCompany; checked: string; admin: boolean }) {
  const { run, pending, error } = useAction();
  const [editing, setEditing] = useState(false);
  const skipped = isSkippedKind(company.kind);

  function rename(name: string) {
    setEditing(false);
    if (name.trim() === company.name) return;
    run(() => renameCompany(company.id, name), "Could not rename this company.");
  }

  function toggle() {
    run(() => setCompanyHidden(company.id, !company.hidden), "Could not update this company.");
  }

  return (
    <TableRow className={cn(company.hidden && "text-muted-foreground")}>
      <TableCell className="whitespace-normal">
        {editing ? (
          <Input
            defaultValue={company.name}
            maxLength={MAX_FIELD_LENGTH}
            aria-label={`New name for ${company.name}`}
            className="h-8 max-w-xs"
            autoFocus
            onBlur={(event) => rename(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") setEditing(false);
            }}
          />
        ) : company.careers_url ? (
          <a
            href={company.careers_url}
            target="_blank"
            rel="noreferrer"
            className={cn("font-medium hover:underline", company.hidden && "line-through")}
          >
            {company.name}
          </a>
        ) : (
          <span className={cn("font-medium", company.hidden && "line-through")}>{company.name}</span>
        )}
        {admin && !editing && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-1 align-middle"
            onClick={() => setEditing(true)}
            disabled={pending}
            aria-label={`Rename ${company.name}`}
          >
            <Pencil />
          </Button>
        )}
        {company.kind && company.kind !== "employer" && (
          <span className="ml-2 inline-flex rounded-full bg-violet-100 px-2 py-0.5 text-xs text-violet-800 dark:bg-violet-950 dark:text-violet-300">
            {company.kind === "staffing" ? "Staffing agency" : "Aggregator"}
          </span>
        )}
        {company.hidden && (
          <span className="ml-2 inline-flex rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
            {skipped ? "Not searched" : "Hidden"}
          </span>
        )}
        {error && <p className="mt-1 text-sm text-destructive">{error}</p>}
      </TableCell>
      <TableCell className="text-right tabular-nums">{company.open_jobs.toLocaleString()}</TableCell>
      <TableCell>{checked}</TableCell>
      <TableCell>
        <div className="flex justify-end">
          {!skipped && (
            <Button
              variant="ghost"
              size="sm"
              onClick={toggle}
              disabled={pending}
              aria-label={company.hidden ? `Show ${company.name} in searches` : `Hide ${company.name} from searches`}
            >
              {company.hidden ? <Eye /> : <EyeOff />}
              {company.hidden ? "Show" : "Hide"}
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}
