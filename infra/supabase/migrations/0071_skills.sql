-- Each user's answers on whether they have a skill a job asks for, with where they used it and the resume line
-- written from that for skills they have.
create table public.skills (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  has boolean not null,
  detail text check (char_length(detail) <= 300),
  line text check (char_length(line) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, name)
);

create trigger skills_touch_updated_at
  before update on public.skills
  for each row execute function public.touch_updated_at();

alter table public.skills enable row level security;

create policy "own skills" on public.skills
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
