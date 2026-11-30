-- A job added from a PDF can have no link.
alter table public.postings alter column url drop not null;
