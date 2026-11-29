# Job Sources

The agent reads open jobs from applicant tracking systems (ATS): their public job board APIs, the JSON endpoints their own career pages call (Workday, BambooHR, Oracle), a Teamtailor RSS feed and, for iCIMS and Jobvite, their HTML career pages. It also reads Hacker News "Who is hiring?" threads. None of them need credentials. This document covers how the source layer is built and what each source looks like, as verified against the live sites on the date each section gives (2026-10-29 unless stated).

## Architecture

### File Locations

| File | Purpose |
|------|---------|
| `app/sources/base.py` | `Posting` (the normalized job), `BoardNotFound`, `CompanyNotFound`, and the abstract `JobSource` class |
| `app/sources/__init__.py` | Registry (`SOURCES`) and the functions the rest of the app calls: `find_company`, `fetch_board`, `describe`, `board_from_url`, `board_hosts`, `source_named` |
| `app/sources/<system>.py` | One `JobSource` subclass per system: its endpoints and how its JSON maps to `Posting`, nothing else |
| `app/sources/text.py` | Helpers adapters share: `html_to_text`, `join_locations`, `workplace_from_location`, `country_name`, `with_country`, `job_posting_ld` (a job page's schema.org JobPosting) |
| `app/agents/hiring_threads/` | Hacker News "Who is hiring?" posts: reading the threads and the Haiku call that lists each post's roles. Not a `JobSource` (see below) |
| `app/sources/filters.py` | Search filters applied after fetching: `matches_keywords`, `matches_workplace`, `matches_location`, `remote_in_us` |
| `infra/supabase/migrations/*` | The `job_source` enum lists every system a posting or company row can come from |

### Layers

```
┌──────────────────────┐   ┌───────────────────────────┐   ┌──────────────────────┐
│ Orchestrator /        │──▶│ Registry (__init__.py)     │──▶│ JobSource subclass    │
│ discovery agent       │   │ find_company, fetch_board, │   │ fetch / describe      │
│                       │   │ describe, board_from_url   │   │ (per-system mapping)  │
└──────────────────────┘   └───────────────────────────┘   └──────────┬───────────┘
                                                                        │ inherits
                                                             ┌──────────▼───────────┐
                                                             │ JobSource (base.py)   │
                                                             │ HTTP client, 404 →    │
                                                             │ BoardNotFound, URL    │
                                                             │ parsing, name guesses │
                                                             └──────────────────────┘
```

Callers outside `app/sources/` only use the registry functions. They never import a specific system's module.

### What `JobSource` owns

| Member | Behavior | Override when |
|--------|----------|---------------|
| `fetch(board, company)` | Abstract. Returns every open posting on the board. Raises `BoardNotFound` when the board doesn't exist | Always implemented |
| `describe(posting)` | Returns `posting.description` | The system's job list omits descriptions (SmartRecruiters) |
| `board_candidates(company)` | Compact and hyphenated lowercase spellings: `Scale AI` → `scaleai`, `scale-ai` | The system names boards differently |
| `board_from_url(url)` | First path segment of a URL on one of `board_hosts`, lowercased, skipping `reserved_paths` | The board lives elsewhere in the URL (Recruitee subdomains, Workday) |
| `careers_url(board)` | The company's public job listing page: `https://{board_hosts[0]}/{board}`, saved on `companies.careers_url` whenever a company is checked | The page lives elsewhere (Greenhouse uses `job-boards.greenhouse.io`, Recruitee a subdomain, Workday `tenant.server/site`) |
| `default_name(board)` | Name shown for a newly discovered board until its jobs give one: `scale-ai` → `Scale Ai` | The board string isn't a name (Workday) |
| `_get_json(board, url, params)`, `_post_json(board, url, body)`, `_get_text(board, url, params)` | Request with the shared client (JSON, or text for XML and HTML); a status in `not_found_statuses` (404 by default) raises `BoardNotFound`; other errors raise. Redirects aren't followed, so a system that redirects unknown boards lists 302 there | |

Class attributes each subclass sets: `name` (the enum value), `label` (for messages), `board_hosts` (public job page hosts, also used to limit discovery web searches; a parent domain such as `myworkdayjobs.com` also covers its subdomains in the search), and optionally `reserved_paths` (site pages that aren't boards) and `not_found_statuses`.

### Posting fields

| Field | Meaning |
|-------|---------|
| `source`, `board` | The system and the company's board name on it; together they identify a company in the `companies` table |
| `external_id` | The job's ID on that system; unique per `source` in the `postings` table |
| `title`, `company`, `url` | As shown to the user. `company` is the system's name for the company when it gives one, else the name the caller passed |
| `location` | All locations joined with `; ` |
| `description` | Plain text. May be empty when the job list omits it; `describe` fills it in before scoring |
| `posted_at` | Publication time, timezone aware |
| `workplace_type` | `onsite`, `hybrid`, `remote`, or null when the system doesn't say |

### Behavior shared across systems (outside `app/sources/`)

- **Lookup** (`find_company`): tries each system's name guesses; the board with the most postings wins, since companies that switch systems often leave a stale board behind. It returns a `CompanyBoard` (system, board, name, postings). A board with no postings still counts as found: some systems keep dormant accounts (Workable has empty `publix` and `cvshealth` accounts), and the search reports "Found Publix, but it has no open jobs listed." and records the company in the directory.
- **Web lookup** (`web_lookup` in the orchestrator): when no name guess matches, the run fails with `error_code = 'company_not_found'` and the Tracker offers "Search the web for {company}". That re-run sets `web_lookup` on the rule, which runs two web searches limited to `board_hosts()` and keeps only boards whose identifier or job company name contains the company's name (letters and digits, lowercase); the one with the most postings wins. It's the only way to reach Workday boards by company name. NVIDIA: 2 searches, about 2 cents.
- **Retries** (`app/sources/http.py`): every request to a job system or Hacker News retries a 429, a 500, 502, 503 or 504, or a dropped connection after 2, 4 and 8 seconds, or after the wait a 429 asks for, up to 30 seconds. A timeout is retried once. Other failures aren't retried.
- **Directory fetches** (`app/agents/orchestrator.py`): 16 boards at a time, each fetched once; the daily refresh fetches the boards it couldn't reach once more after the rest. A board whose requests still fail after their retries is reported as unreachable, and its warning logs the wait the system asked for, if any. Three "not found" answers in a row remove the company from the directory.
- **Board cache** (`cached_fetch` in the registry): each board's postings are kept in memory and reused for 6 hours (`CACHE_SECONDS`); a restart of the agent clears it. Boards that don't exist aren't kept.
- **Closed postings** (`mark_closed` in the orchestrator): after a board is read, the user's tracked postings it no longer lists get `postings.closed_at`, and ones it lists again are reopened. A fetch that hit its system's limit (`max_jobs`, Workday's 2,000) is skipped, since missing jobs may still be open. With the cache, a closing can show up to 6 hours late.
- **Descriptions** (`with_descriptions` in the orchestrator): fetched only for the jobs about to be scored, then saved to `postings`. A job whose description can't be fetched is skipped, not scored blind.
- **Discovery** (`app/agents/discovery/agent.py`): web searches limited to `board_hosts()`; result URLs go through `board_from_url` to find new boards. It runs on a search across all companies while the directory has fewer than 25 companies, when no run in `directory_discoveries` used the same keywords (compared ignoring case, spacing and order), or when the last run is over 7 days old. Each run is logged there with its keywords and how many boards it found and added.
- **Naming and kind** (`name_companies`): newly discovered boards get their company's name and kind (`employer`, `staffing`, `aggregator`, saved on `companies.kind`) from one small Haiku call that reads the titles of the search results that pointed to each board (`cvshealth.wd1/cvs_health_careers` → `CVS Health`, employer). A company found by name or web lookup is labeled the first time it's found. Searches across all companies skip staffing and aggregator companies unless the user chose Show (a `hidden_companies` row with `hidden = false`).
- **Import** (`import_companies` in the orchestrator, `POST /runs/import`): the Companies page takes up to 100 careers page URLs or company names and starts an `import` run. Names go through `find_company`; URLs through `board_from_url`. One `name_companies` call names and labels every new company before URL boards are fetched, so their jobs carry the real name. New companies are saved with `found_by = 'import'`; ones already in the directory are counted and left as they are.
- **One entry per company** (`remove_duplicate_names` in the orchestrator): after discovery, import or a company search adds companies, entries with the same name (ignoring case and spacing) are merged. The board with the most open jobs stays (the older entry on a tie) and the others are deleted, along with users' Hide/Show choices for them. An import whose company is merged away this way counts as "already in the directory". Two different companies that share a name are merged too.
- **Countries in locations**: Lever's `country` code and SmartRecruiters' country code are written out as names (`IN` → `India`, so they can't be read as US state codes), and Ashby's address country is appended when the location text lacks it. The search filters rely on this to keep jobs outside the US out of searches with no location. Boards already in the directory keep their names. Systems whose jobs carry a company name (Greenhouse, SmartRecruiters, Workable, Recruitee) overwrite it with theirs on the next check.

## Adding a system

1. Verify the public endpoint by hand: a known company, an unknown one (does it 404?), pagination, and whether descriptions, locations, workplace type and dates are included.
2. Add `app/sources/<system>.py` with a `JobSource` subclass. Override only what differs from the defaults above.
3. Register the class in `SOURCES` in `app/sources/__init__.py` and add its name to `SourceName` in `base.py`.
4. Add a migration: `alter type public.job_source add value '<system>';`, and the same value to `JobSourceRow` in `apps/web/src/lib/db/schema.ts`.
5. Add `tests/test_<system>.py` (mocked with `respx`) and a URL case to `test_board_from_url_covers_every_system`.
6. Document the API below.

## Systems in use

### Greenhouse

| | |
|---|---|
| Endpoint | `GET https://boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true` |
| Unknown board | 404 |
| Pagination | None; one response holds every job |
| Description | `content`: entity-escaped HTML (unescaped, then converted to text) |
| Company name | `company_name` |
| Location | `location.name` |
| Workplace type | Not provided. Inferred from the location text: "remote" or "hybrid" in it, else null |
| Posted | `first_published`, falling back to `updated_at` |
| Job URL | `absolute_url` |
| Job page hosts | `boards.greenhouse.io`, `job-boards.greenhouse.io` (board is the first path segment; `embed`, `job-openings`, `jobs` are site pages) |

### Lever

| | |
|---|---|
| Endpoint | `GET https://api.lever.co/v0/postings/{board}?mode=json` |
| Unknown board | 404 |
| Pagination | None |
| Description | `descriptionPlain`, then each entry of `lists` (title plus HTML items), then `additionalPlain` |
| Company name | Not provided |
| Location | `categories.location` plus `categories.allLocations` |
| Workplace type | `workplaceType`: `onsite`, `hybrid`, `remote`; `unspecified` maps to null |
| Posted | `createdAt` (milliseconds since epoch) |
| Job URL | `hostedUrl` |
| Job page host | `jobs.lever.co` |
| Note | Large boards are large responses: Jobgether's was 52 MB with 4,291 jobs |

### Ashby

| | |
|---|---|
| Endpoint | `GET https://api.ashbyhq.com/posting-api/job-board/{board}` |
| Unknown board | 404 |
| Pagination | None |
| Description | `descriptionPlain` |
| Company name | Not provided |
| Location | `location` plus each `secondaryLocations[].location` |
| Workplace type | `workplaceType`: `OnSite`, `Hybrid`, `Remote`, or null. `isRemote` is unreliable (true for hybrid jobs) and is not used |
| Posted | `publishedAt` |
| Job URL | `jobUrl` |
| Listed | Jobs with `isListed: false` are skipped |
| Job page host | `jobs.ashbyhq.com` |

### SmartRecruiters

| | |
|---|---|
| List endpoint | `GET https://api.smartrecruiters.com/v1/companies/{board}/postings?limit=100&offset={n}` |
| Detail endpoint | `GET https://api.smartrecruiters.com/v1/companies/{board}/postings/{id}` |
| Unknown board | **200 with an empty list**, not 404. An empty board is treated as not found |
| Pagination | `limit` up to 100 with `offset`; `totalFound` gives the total. Bosch (5,038 jobs) takes 51 requests, about 30 seconds |
| Description | **Not in the list.** `describe` reads the detail endpoint's `jobAd.sections` (company description, job description, qualifications, additional information), each HTML |
| Company name | `company.name` |
| Location | `location.city`, `location.region`, `location.country` (a two-letter code) |
| Workplace type | `location.remote` → remote, `location.hybrid` → hybrid, else onsite |
| Posted | `releasedDate` |
| Job URL | Built as `https://jobs.smartrecruiters.com/{board}/{id}` (the detail endpoint's `postingUrl` adds a title slug; both open the job) |
| Board names | Case-insensitive (`BoschGroup` and `boschgroup` both work). Real IDs are often not the plain company name, so lookup rarely finds them; discovery is the main way in |
| Job page host | `jobs.smartrecruiters.com` |

### Workable

| | |
|---|---|
| Endpoint | `GET https://apply.workable.com/api/v1/widget/accounts/{board}?details=true` |
| Unknown board | 404. Board names are lowercase (`HuggingFace` 404s, `huggingface` works) |
| Pagination | None |
| Description | `description` (HTML), included because of `details=true` |
| Company name | Top-level `name` |
| Location | Each `locations[]` entry as city, region, country |
| Workplace type | Only `telecommuting` (true → remote); everything else is null |
| Posted | `published_on`, a date without time (stored as midnight UTC) |
| Job URL | `url` (`https://apply.workable.com/j/{shortcode}`, which has no board in it) |
| Job page host | `apply.workable.com` (board is the first path segment; `j` and `api` are site paths) |
| Not used | `POST /api/v3/accounts/{board}/jobs` also works and has a `workplace` field, but no descriptions |

### Recruitee

| | |
|---|---|
| Endpoint | `GET https://{board}.recruitee.com/api/offers/` |
| Unknown board | 404 |
| Pagination | None |
| Description | `description` then `requirements`, both HTML |
| Company name | `company_name` |
| Location | `location` |
| Workplace type | `remote`, `hybrid`, `on_site` booleans, checked in that order; all false → null |
| Posted | `published_at`, formatted `2026-10-28 13:21:58 UTC` |
| Job URL | `careers_url` (often the company's own careers domain) |
| Status | Only `status: published` offers are kept |
| Job page host | `{board}.recruitee.com`: the board is the **subdomain**, so `board_from_url` is overridden. Companies on a custom careers domain can't be found through discovery |

### Workday

**Not a published API.** These are the JSON endpoints Workday's own career pages call. They need no credentials, but Workday could change or block them without notice.

| | |
|---|---|
| List endpoint | `POST https://{tenant}.{server}.myworkdayjobs.com/wday/cxs/{tenant}/{site}/jobs` with `{"limit": 20, "offset": n, "appliedFacets": {}, "searchText": ""}` |
| Detail endpoint | `GET https://{tenant}.{server}.myworkdayjobs.com/wday/cxs/{tenant}/{site}{externalPath}` |
| Board | Three values identify a company: tenant, server (`wd1`, `wd5`, `wd503`...) and site. Stored as `tenant.server/site`, lowercase, e.g. `nvidia.wd5/nvidiaexternalcareersite`. Site names are case-insensitive |
| Unknown board | 404 for an unknown site, **422** for an unknown tenant; both count as not found. A wrong server number also returns 422 |
| Pagination | **At most 20 per request** (50 or 100 return 400). **At most 2,000 jobs per query**: offsets past 2,000 return the first page again, so a bigger board is cut at 2,000. Only the first page's `total` is reliable (later pages can report 0). Pages after the first are read 8 at a time: NVIDIA's 2,000 jobs take about 15 seconds; one at a time took about 1.5 seconds per request |
| Search | `searchText` matches broadly ("software engineer", quoted or not, matched 1,779 of NVIDIA's 2,000), so it isn't used |
| Description | **Not in the list.** `describe` reads `jobPostingInfo.jobDescription` (HTML) from the detail endpoint |
| Company name | Not in the list. `default_name` uses the tenant (`cvshealth` → `Cvshealth`) |
| Location | `locationsText`, except that jobs in several places say only "6 Locations". For those, the main location comes from the path (`/job/US-CA-Santa-Clara/...` → `US CA Santa Clara and 5 more`). On NVIDIA this applied to about 37% of jobs |
| Workplace type | Not provided. Inferred from the location text ("Remote" in it); nothing marks on-site or hybrid |
| Posted | **Relative text only**: `Posted Today`, `Posted Yesterday`, `Posted 3 Days Ago`, `Posted 30+ Days Ago` (counted as 30 days). The detail endpoint's `startDate` is exact but isn't fetched for every job |
| Job ID | `externalPath` (e.g. `/job/US-CA-Remote/Senior-Engineer_JR2025019`); a few entries have no path and are skipped |
| Job URL | `https://{tenant}.{server}.myworkdayjobs.com/{site}{externalPath}` |
| Lookup | Boards can't be guessed from a company name (`board_candidates` returns nothing); they come from discovery |
| Job page host | `{tenant}.{server}.myworkdayjobs.com/{locale?}/{site}/...`, where the optional locale looks like `en-US` and `wday` paths are the API, not boards |
| Verified | NVIDIA (2,000 jobs), Workday (400), CVS Health (2,000, capped), Surescripts (23). One discovery call found 4 Workday boards among 25 |

### Personio

Verified on 2026-11-02.

| | |
|---|---|
| Endpoint | `GET https://{board}.jobs.personio.de/xml` (XML, not JSON). The same boards answer on `jobs.personio.com` |
| Unknown board | 404. A real company with no open jobs returns an empty `<workzag-jobs>` list |
| Pagination | None |
| Description | `jobDescriptions/jobDescription`, each a `name` heading and an HTML `value`. **Only in the language the job was written in**: `?language=en` returns English jobs' descriptions and leaves German ones empty, the default feed the reverse. The English feed is read first and the default feed fills in the rest (a second request only when needed) |
| Company name | Not given (`subcompany` is a legal entity name). The board's directory name is used |
| Location | `office` plus `additionalOffices/office`, city names only (`Berlin`, `Augsburg`, `Remote`), **no country** |
| Workplace type | Not provided. Inferred from `office` ("Remote" in it) |
| Posted | `createdAt`, ISO 8601 |
| Job URL | `https://{board}.jobs.personio.de/job/{id}` |
| Job page host | `{board}.jobs.personio.de` or `.com`: the board is the **subdomain** |
| Verified | meteocontrol (47 jobs), GoKarla (4), arconsis (2). Customers are mostly German and other European companies |

### BambooHR

**Not a published API.** These are the JSON endpoints BambooHR's own careers pages call. Verified on 2026-11-02.

| | |
|---|---|
| List endpoint | `GET https://{board}.bamboohr.com/careers/list` |
| Detail endpoint | `GET https://{board}.bamboohr.com/careers/{id}/detail` |
| Unknown board | **302 redirect** to `https://www.bamboohr.com/`; counts as not found (redirects aren't followed). A real company with no jobs returns `{"meta": {"totalCount": 0}, "result": []}` |
| Pagination | None |
| Description | **Not in the list.** `describe` reads `result.jobOpening.description` (HTML) from the detail endpoint |
| Company name | Not given. The board's directory name is used |
| Location | `location.city` and `location.state` (often the same text), plus `atsLocation` city, state or province and country when set. The list has **no country** for most jobs; only the detail endpoint's `location.addressCountry` has it |
| Workplace type | `isRemote: true` → remote; otherwise inferred from the location text. `locationType` is also sent, but only `"0"` was seen, so it isn't read |
| Posted | **Not in the list.** The detail endpoint's `datePosted` isn't fetched for every job, so postings are undated and pass the Posted within filter |
| Job URL | `https://{board}.bamboohr.com/careers/{id}` |
| Job page host | `{board}.bamboohr.com`: the board is the **subdomain**; `www` and other site hosts are reserved |
| Verified | Hubstaff (2 jobs); Toggl, Zapier and MailerLite have accounts with no open jobs |

### iCIMS

**Not an API.** These are iCIMS's HTML career pages, so a template change can break them. Verified on 2026-11-02.

| | |
|---|---|
| List page | `GET https://{board}.icims.com/jobs/search?ss=1&in_iframe=1&pr={page}` (pages from 0). Each `li.iCIMS_JobCardItem` is one job; `Page 1 of N` gives the page count |
| Board | The whole subdomain, which varies by company: `careers-gdms`, `careers-healthedge`, `hubcareers-docusign`. `board_candidates` guesses `careers-{name}` |
| Unknown board | 404 |
| Pagination | About 20 cards per page. Pages after the first are read 8 at a time, up to 100 pages (GDMS: 632 jobs in 32 pages, about 2.4 seconds) |
| Description | **Not in the list.** `describe` reads the job page's JSON-LD `description` (HTML) |
| Company name | Not in the list (JSON-LD `hiringOrganization` has it). `default_name` drops the `careers-` prefix |
| Location | **Varies by company**: a header field (HealthEdge) or a "Job Location" field (GDMS). Coded as `US-MA-Pittsfield`, written out as `Pittsfield, MA, United States` |
| Workplace type | Not provided. Inferred from the location ("US-Remote") |
| Posted | Only when the company shows it: the `title` of the posted-date span, `11/2/2026 12:00 PM` (no time zone; read as UTC). HealthEdge's cards have none |
| Job URL | The card link without `?in_iframe=1` |
| Verified | GDMS (632 jobs), HealthEdge (54) |

### Jobvite

**Not an API.** These are Jobvite's HTML career pages, so a template change can break them. Verified on 2026-11-02.

| | |
|---|---|
| List page | `GET https://jobs.jobvite.com/{board}/jobs`: tables grouped by department, each row a `td.jv-job-list-name` link and a `td.jv-job-list-location` |
| Unknown board | **302** to Jobvite's support or search site; counts as not found |
| Pagination | None seen (NinjaOne's 74 jobs are on one page) |
| Description | **Not in the list.** `describe` reads the job page's JSON-LD `description` (HTML) |
| Company name | Not in the list. The board's directory name is used |
| Location | The cell text, e.g. `Mountain View, California`. Jobs in several places say only `2 Locations` (or `Remote , 19 Locations`) |
| Workplace type | Not provided. Inferred from the location text |
| Posted | Not in the list (JSON-LD `datePosted` has it), so jobs are undated |
| Job URL | `https://jobs.jobvite.com/{board}/job/{id}` |
| Verified | Egnyte (28 jobs), NinjaOne (74), Optimizely (16) |

### Gem

Verified on 2026-11-25.

| | |
|---|---|
| Endpoint | `GET https://api.gem.com/job_board/v0/{board}/job_posts/` |
| Unknown board | 404 |
| Pagination | None; one response holds every job |
| Description | `content`: HTML |
| Company name | Not provided |
| Location | Each of `offices[].location.name`, then `location.name` |
| Workplace type | `location_type`: `in_office` → onsite, `hybrid`, `remote` |
| Posted | `first_published_at`, falling back to `created_at` |
| Job URL | `absolute_url` |
| Job page host | `jobs.gem.com` (board is the first path segment) |

### Rippling

Verified on 2026-11-25.

| | |
|---|---|
| List | `GET https://api.rippling.com/platform/api/ats/v1/board/{board}/jobs` |
| One job | `GET .../board/{board}/jobs/{uuid}`, used by `describe` |
| Unknown board | 404 |
| Pagination | None |
| Description | Not in the list. The job's `description.company` then `description.role`, both HTML |
| Company name | Not provided in the list |
| Location | `workLocation.label` |
| Workplace type | Not provided. Inferred from the location text |
| Posted | Not in the list, so null |
| Job URL | `url` |
| Job page host | `ats.rippling.com`. The board is the first path segment, after an optional locale segment (`/en-ca/`), so `board_from_url` is overridden |

### Pinpoint

Verified on 2026-11-25.

| | |
|---|---|
| Endpoint | `GET https://{board}.pinpointhq.com/postings.json` |
| Unknown board | 404 |
| Pagination | None |
| Description | `description`, `key_responsibilities`, `skills_knowledge_expertise` and `benefits` (HTML), each after its `*_header` when one is set |
| Company name | Not provided |
| Location | `location.name` (e.g. "Remote - USA"), falling back to `location.city` and `location.province` |
| Workplace type | `workplace_type`: `remote`, `hybrid`, `onsite`; otherwise inferred from the location |
| Posted | Not provided, so null |
| Job URL | `url` |
| Job page host | `{board}.pinpointhq.com`: the board is the **subdomain** |

### Teamtailor

Verified on 2026-11-25. **An RSS feed**, read as XML.

| | |
|---|---|
| Endpoint | `GET https://{board}.teamtailor.com/jobs.rss` |
| Unknown board | 404 |
| Pagination | None |
| Description | `<description>`: entity-escaped HTML |
| Company name | The channel's `<title>` |
| Location | Each `<tt:location>`'s `<tt:name>` (namespace `https://teamtailor.com/locations`) |
| Workplace type | `<remoteStatus>`: `fully` → remote, `hybrid`; anything else null |
| Posted | `<pubDate>` (RFC 822) |
| Job ID, URL | `<guid>`, `<link>` |
| Job page host | `{board}.teamtailor.com`: the board is the **subdomain**. Companies on their own careers domain can't be found |

### Polymer

Verified on 2026-11-25.

| | |
|---|---|
| List | `GET https://api.polymer.co/v1/hire/organizations/{board}/jobs?page={n}` |
| One job | `GET .../organizations/{board}/jobs/{id}`, used by `describe` |
| Unknown board | **422** |
| Pagination | `page`, from 1, until `meta.is_last` |
| Description | Not in the list. The job's `description`: HTML |
| Company name | `organization_name` |
| Location | `display_location` (e.g. "Amsterdam, NL") |
| Workplace type | `remoteness_pretty`: `Remote`, `Hybrid`, `On-site` |
| Posted | `published_at`, falling back to `created_at` |
| Job URL | `job_post_url` |
| Job page host | `jobs.polymer.co` (board is the first path segment) |

### Oracle Recruiting Cloud

Verified on 2026-11-25 against JPMorganChase (6,784 open jobs). **Not a published API**: the JSON endpoint Oracle's own career pages call.

| | |
|---|---|
| Board | `{tenant}.fa/{site}` or `{tenant}.fa.{region}/{site}`: the host before `.oraclecloud.com` and the site number from the page URL, lowercased (e.g. `jpmc.fa/cx_1001`). Site numbers are case-insensitive |
| List | `GET https://{host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList&finder=findReqs;siteNumber={SITE},limit=200,offset={n},sortBy=POSTING_DATES_DESC` |
| One job | `GET .../recruitingCEJobRequisitionDetails?onlyData=true&expand=all&finder=ById;Id="{id}",siteNumber={SITE}`, used by `describe` |
| Unknown board | An unknown site number answers with the tenant's **default site**, and an unknown tenant doesn't resolve. Boards only come from job links, so neither is checked |
| Pagination | `limit` up to 200 and `offset`; `items[0].TotalJobsCount` sets how many pages. Read newest first, up to 2,000 jobs |
| Rate limit | `max_requests = 8`, with 429 retries |
| Description | Not in the list. `ExternalDescriptionStr`, `ExternalResponsibilitiesStr`, `ExternalQualificationsStr`, all HTML |
| Company name | Not provided |
| Location | `PrimaryLocation` |
| Workplace type | `WorkplaceType` is usually empty; inferred from it or the location |
| Posted | `PostedDate` (a date) |
| Job URL | `https://{host}/hcmUI/CandidateExperience/en/sites/{SITE}/job/{id}` |
| Name lookups | Board names can't be guessed from a company name, so `board_candidates` returns none |

## Hacker News "Who is hiring?"

Not a `JobSource`: one monthly thread holds posts from hundreds of companies, so it doesn't fit a per-company board. Verified on 2026-11-02.

| | |
|---|---|
| Threads | `GET https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring`, keeping titles that start with "Ask HN: Who is hiring?". The two newest threads are read, since the current one is thin early in the month |
| Posts | `GET https://hn.algolia.com/api/v1/items/{thread}`: top-level `children` with HTML `text` and `created_at`. October 2026 had 261 posts; the two threads read on 2026-11-02 had 325 (median 1,066 characters) |
| Extraction | Free text, so one Haiku call per 25 posts (4 in parallel) lists each role's company, title, location and workplace type. Each role is saved as a posting: `source = 'hackernews'`, `board` = the company name as a slug, `external_id` = `{comment id}-{role number}`, `url` = the post on news.ycombinator.com, `description` = the whole post |
| When | Searches across all companies only. Posts already saved as postings aren't read again; posts that listed no role are read again on the next search. A failure skips Hacker News for that search |
| Not covered | Hidden companies and company kinds don't apply; closed postings aren't detected |

## Systems checked but not in use

| System | Status |
|--------|--------|
| IBM Kenexa BrassRing | Used by Publix. No public listing endpoint found; only reachable through an aggregator |
| JazzHR (`applytojob.com`) | 2026-11-25: only an HTML list page; no JSON endpoint found |
| Dover (`app.dover.com`) | 2026-11-25: no public listing endpoint found |
| Y Combinator Work at a Startup | 2026-11-25: answers a plain request with 406 |
