import { APPLICATION_STATUSES, JOB_SORTS, type ApplicationStatusRow, type JobFilters, type JobSort } from "@/lib/db";

/** The Tracker or Jobs list settings read from the address: sort, filters, page and whether the Tracker shows rated jobs. */
export type JobQuery = {
  rated: boolean;
  sort: JobSort;
  filters: JobFilters;
  page: number;
  params: Record<string, string>;
};

type SearchParams = Record<string, string | string[] | undefined>;

/** The first value of a search param, trimmed; empty when missing. */
export function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

/**
 * Reads `?view=rated`, `?sort=`, `?status=`, `?company=`, `?open=1`, `?noclearance=1`, `?recent=1`,
 * `?salary=` (a yearly minimum) and `?page=`, ignoring unknown values.
 * `params` holds the recognized settings other than the page, for links that
 * keep them; a sort equal to `defaultSort` is left out.
 */
export function parseJobQuery(searchParams: SearchParams, defaultSort: JobSort = "desc"): JobQuery {
  const rated = first(searchParams.view) === "rated";
  const sortValue = first(searchParams.sort);
  const sort = (JOB_SORTS as readonly string[]).includes(sortValue) ? (sortValue as JobSort) : defaultSort;
  const statusValue = first(searchParams.status);
  const status = (APPLICATION_STATUSES as readonly string[]).includes(statusValue)
    ? (statusValue as ApplicationStatusRow)
    : undefined;
  const company = first(searchParams.company) || undefined;
  const hideClosed = first(searchParams.open) === "1";
  const hideClearance = first(searchParams.noclearance) === "1";
  const postedRecently = first(searchParams.recent) === "1";
  const salary = Number(first(searchParams.salary));
  const minSalary = Number.isFinite(salary) && salary > 0 ? Math.round(salary) : undefined;

  const params: Record<string, string> = {};
  if (rated) params.view = "rated";
  if (sort !== defaultSort) params.sort = sort;
  if (status) params.status = status;
  if (company) params.company = company;
  if (hideClosed) params.open = "1";
  if (hideClearance) params.noclearance = "1";
  if (postedRecently) params.recent = "1";
  if (minSalary) params.salary = String(minSalary);

  return {
    rated,
    sort,
    filters: { status, company, hideClosed, hideClearance, minSalary, postedRecently },
    page: Number(first(searchParams.page)) || 1,
    params,
  };
}

/** A list URL with the given settings, leaving out empty ones. */
export function jobListHref(basePath: string, params: Record<string, string>): string {
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value)).toString();
  return query ? `${basePath}?${query}` : basePath;
}
