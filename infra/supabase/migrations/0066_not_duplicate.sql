-- A job the user marked as not a duplicate of another job with the same company and title.
alter table public.applications add column not_duplicate boolean not null default false;
