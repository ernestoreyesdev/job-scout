"use client";

import Link from "next/link";
import type { ChangeEvent, ReactNode } from "react";

import { APPLICATION_STATUSES, RECENT_POSTING_DAYS, STATUS_LABELS, type ApplicationStatusRow, type JobSort } from "@/lib/db";
import { jobListHref, type JobQuery } from "@/lib/job-query";

const SORT_LABELS: Record<JobSort, string> = {
  status: "Furthest along",
  desc: "Best match",
  asc: "Lowest score",
  posted: "Newest posted",
  added: "Recently added",
};

/** Dollars the minimum salary field moves by. */
const SALARY_STEP = 5000;
const PILL = "h-8 rounded-full border border-input bg-transparent px-3 text-sm shadow-xs hover:border-foreground/30";

/**
 * Filter bar for the Tracker and Jobs, followed by the page's own `actions`. Each control submits the form as a GET
 * as soon as it changes. Jobs whose details were never read pass the salary and clearance filters, and the rated
 * view stays selected through filter changes and Reset.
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
  const kept: Record<string, string> = query.rated ? { view: "rated" } : {};
  const active = Object.keys(query.params).length > Object.keys(kept).length;

  return (
    <div className="grid gap-2 rounded-xl border bg-card p-3 text-sm shadow-xs sm:flex sm:flex-wrap sm:items-center">
      <form key={new URLSearchParams(query.params).toString()} method="get" action={basePath} className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-1 sm:flex-wrap">
        {query.rated && <input type="hidden" name="view" value="rated" />}
        <span className="col-span-2 pl-1 font-medium sm:mr-auto">
          {total} {total === 1 ? "job" : "jobs"}
        </span>
        <select name="sort" defaultValue={query.sort} aria-label="Sort" onChange={apply} className={`${PILL} w-full sm:w-auto`}>
          {sorts.map((value) => (
            <option key={value} value={value}>
              {SORT_LABELS[value]}
            </option>
          ))}
        </select>
        <select name="status" defaultValue={query.filters.status ?? ""} aria-label="Status" onChange={apply} className={`${PILL} w-full sm:w-auto`}>
          <option value="">Any status</option>
          {statuses.map((status) => (
            <option key={status} value={status}>
              {STATUS_LABELS[status]}
            </option>
          ))}
        </select>
        <select name="company" defaultValue={query.filters.company ?? ""} aria-label="Company" onChange={apply} className={`${PILL} w-full min-w-0 sm:w-auto sm:max-w-48`}>
          <option value="">Any company</option>
          {companies.map((company) => (
            <option key={company} value={company}>
              {company}
            </option>
          ))}
        </select>
        <label className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <span className="shrink-0">Min salary</span>
          <input
            type="number"
            name="salary"
            min={0}
            step={SALARY_STEP}
            defaultValue={query.filters.minSalary ?? ""}
            onBlur={(event) => {
              const changed = event.currentTarget.value !== String(query.filters.minSalary ?? "");
              if (changed) event.currentTarget.form?.requestSubmit();
            }}
            className={`${PILL} w-full min-w-0 sm:w-28`}
          />
        </label>
        <label className="flex h-8 items-center gap-1.5 text-muted-foreground">
          <input type="checkbox" name="open" value="1" defaultChecked={query.filters.hideClosed} onChange={apply} className="size-4 accent-primary" />
          Hide closed
        </label>
        <label className="flex h-8 items-center gap-1.5 text-muted-foreground">
          <input
            type="checkbox"
            name="noclearance"
            value="1"
            defaultChecked={query.filters.hideClearance}
            onChange={apply}
            className="size-4 accent-primary"
          />
          Hide clearance
        </label>
        <label className="flex h-8 items-center gap-1.5 text-muted-foreground">
          <input
            type="checkbox"
            name="recent"
            value="1"
            defaultChecked={query.filters.postedRecently}
            onChange={apply}
            className="size-4 accent-primary"
          />
          Posted in {RECENT_POSTING_DAYS} days
        </label>
        <button type="submit" className="sr-only">
          Apply filters
        </button>
        {active && (
          <Link href={jobListHref(basePath, kept)} className="col-span-2 text-muted-foreground hover:text-foreground">
            Reset
          </Link>
        )}
      </form>
      {actions && <div className="flex flex-wrap items-center justify-end gap-2 justify-self-end">{actions}</div>}
    </div>
  );
}

function apply(event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) {
  event.currentTarget.form?.requestSubmit();
}
