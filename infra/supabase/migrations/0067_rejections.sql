-- Themes Claude found across the user's rejected applications.
alter table public.profiles
  add column rejection_patterns jsonb,
  add column rejection_patterns_at timestamptz;
