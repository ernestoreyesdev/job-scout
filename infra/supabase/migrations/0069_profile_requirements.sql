-- The user's own answers to common posting requirements, compared with each posting's.
alter table public.profiles
  add column years_experience integer check (years_experience between 0 and 60),
  add column needs_sponsorship boolean,
  add column has_clearance boolean;
