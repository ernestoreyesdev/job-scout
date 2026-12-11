-- The user's answers on a job's missing and weak requirements, by requirement: whether they have it and an optional
-- note. Answers now live on each job, so the per-user skills table goes.
drop table public.skills;

alter table public.applications add column gap_answers jsonb not null default '{}'::jsonb;
