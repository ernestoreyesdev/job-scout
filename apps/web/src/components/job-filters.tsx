"use client";

import { ArrowUpDown, Building2, CircleDollarSign, Eye, ListChecks, SlidersHorizontal, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { APPLICATION_STATUSES, RECENT_POSTING_DAYS, STATUS_LABELS, type ApplicationStatusRow, type JobSort } from "@/lib/db";
import { jobListHref, type JobQuery } from "@/lib/job-query";
import { TONES, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";

const SORT_LABELS: Record<JobSort, string> = {
  status: "Furthest along",
  desc: "Best match",
  asc: "Lowest score",
  posted: "Newest posted",
  added: "Recently added",
};

/** Dollars the minimum salary field moves by. */
const SALARY_STEP = 5000;
const PILL = "inline-flex h-8 items-center gap-1.5 rounded-full border border-input bg-transparent px-3 text-sm shadow-xs hover:border-foreground/30";
const FIELD = "h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm";
const CHECKBOX = "size-4 accent-sky-600";

/**
 * Bar for the Tracker and Jobs: the job count, a Sort menu that applies on pick, a Filters panel that applies on
 * Apply, and the page's own `actions`. Filters turns blue with a count while any filter is on. Jobs whose details
 * were never read pass the salary and clearance filters, and the rated view stays selected through sorting,
 * filtering and Reset.
 */
export function JobListFilters({
  basePath,
  query,
  companies,
  total,
  actions,
  statuses = APPLICATION_STATUSES,
  sorts = ["desc", "asc", "posted", "added"],
}: {
  basePath: string;
  query: JobQuery;
  companies: string[];
  total: number;
  actions?: ReactNode;
  statuses?: readonly ApplicationStatusRow[];
  sorts?: readonly JobSort[];
}) {
  const router = useRouter();
  const kept: Record<string, string> = query.rated ? { view: "rated" } : {};
  const { filters } = query;
  const active = [filters.status, filters.company, filters.minSalary, filters.postedRecently, filters.hideClosed, filters.hideClearance].filter(Boolean).length;

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3 text-sm shadow-xs">
      <span className="mr-auto pl-1 font-medium">
        {total} {total === 1 ? "job" : "jobs"}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger className={PILL}>
          <ArrowUpDown aria-hidden className="size-4 text-muted-foreground" />
          <span className="text-muted-foreground">Sort:</span> {SORT_LABELS[query.sort]}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuRadioGroup
            value={query.sort}
            onValueChange={(sort) => router.push(jobListHref(basePath, { ...query.params, sort }))}
          >
            {sorts.map((value) => (
              <DropdownMenuRadioItem key={value} value={value}>
                {SORT_LABELS[value]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Popover>
        <PopoverTrigger className={cn(PILL, active > 0 && cn(TONES.blue, "border-transparent"))}>
          <SlidersHorizontal aria-hidden className="size-4" />
          Filters
          {active > 0 && <span className="rounded-full bg-sky-600 px-1.5 text-xs text-white">{active}</span>}
        </PopoverTrigger>
        <PopoverContent side="bottom" avoidCollisions={false}>
          <form method="get" action={basePath} className="grid gap-3 text-sm">
            {query.rated && <input type="hidden" name="view" value="rated" />}
            <input type="hidden" name="sort" value={query.sort} />
            <Field icon={ListChecks} tone="violet" label="Status">
              <select name="status" defaultValue={filters.status ?? ""} className={FIELD}>
                <option value="">Any status</option>
                {statuses.map((status) => (
                  <option key={status} value={status}>
                    {STATUS_LABELS[status]}
                  </option>
                ))}
              </select>
            </Field>
            <Field icon={Building2} tone="teal" label="Company">
              <select name="company" defaultValue={filters.company ?? ""} className={FIELD}>
                <option value="">Any company</option>
                {companies.map((company) => (
                  <option key={company} value={company}>
                    {company}
                  </option>
                ))}
              </select>
            </Field>
            <Field icon={CircleDollarSign} tone="amber" label="Minimum salary">
              <input type="number" name="salary" min={0} step={SALARY_STEP} defaultValue={filters.minSalary ?? ""} className={FIELD} />
            </Field>
            <fieldset className="grid gap-2 border-t pt-3">
              <legend className="contents">
                <FieldLabel icon={Eye} tone="blue" label="Show only" />
              </legend>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="recent" value="1" defaultChecked={filters.postedRecently} className={CHECKBOX} />
                Posted in the last {RECENT_POSTING_DAYS} days
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="open" value="1" defaultChecked={filters.hideClosed} className={CHECKBOX} />
                Open jobs (hide closed)
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="noclearance" value="1" defaultChecked={filters.hideClearance} className={CHECKBOX} />
                No clearance needed
              </label>
            </fieldset>
            <div className="flex items-center justify-between border-t pt-3">
              <Link href={jobListHref(basePath, { ...kept, ...(query.params.sort && { sort: query.params.sort }) })} className="text-muted-foreground hover:text-foreground">
                Reset
              </Link>
              <button type="submit" className="h-8 rounded-full bg-sky-600 px-4 font-medium text-white hover:bg-sky-700">
                Apply
              </button>
            </div>
          </form>
        </PopoverContent>
      </Popover>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

function Field({ icon, tone, label, children }: { icon: LucideIcon; tone: Tone; label: string; children: ReactNode }) {
  return (
    <label className="grid gap-1.5">
      <FieldLabel icon={icon} tone={tone} label={label} />
      {children}
    </label>
  );
}

function FieldLabel({ icon: Icon, tone, label }: { icon: LucideIcon; tone: Tone; label: string }) {
  return (
    <span className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className={cn("flex size-5 items-center justify-center rounded-md", TONES[tone])}>
        <Icon aria-hidden className="size-3" />
      </span>
      {label}
    </span>
  );
}
