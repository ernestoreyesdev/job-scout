-- When an admin renamed the company; a renamed company keeps its name through refreshes.
alter table public.companies add column name_edited_at timestamptz;
