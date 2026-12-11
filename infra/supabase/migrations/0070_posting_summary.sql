-- A short summary of each scored posting, and the job board a Hacker News role links to.
alter table public.postings
  add column summary text,
  add column linked_source public.job_source;
