-- The Tracker holds only new, unrated jobs: changing a job's status puts it on the Tracker only when it's new, rating it
-- takes it off and saves it when rated good while new, and clearing a new job's rating returns it. Status history also
-- records the status a rating sets.
create function public.apply_tracker_rules()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    new.in_tracker := new.status = 'new';
  end if;
  if new.fit_label is distinct from old.fit_label then
    if new.fit_label is null then
      new.in_tracker := new.in_tracker or new.status = 'new';
    else
      new.in_tracker := false;
      if new.fit_label = 'good' and new.status = 'new' then
        new.status := 'saved';
      end if;
    end if;
  end if;
  return new;
end;
$$;

create trigger applications_tracker_rules
  before update of status, fit_label on public.applications
  for each row execute function public.apply_tracker_rules();

drop trigger applications_record_status on public.applications;

create trigger applications_record_status
  after insert or update of status, fit_label on public.applications
  for each row execute function public.record_application_status();
