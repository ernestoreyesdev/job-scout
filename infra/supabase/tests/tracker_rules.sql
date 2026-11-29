-- The Tracker holds only new, unrated jobs: a status change or a rating moves a job on or off it, rating a new job good
-- saves it, and other writes leave it where it is. Runs in a transaction that is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(8);

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000e1', 'tracker@example.com');
insert into postings (source, board, external_id, title, company, url)
select 'lever', 'acme', job, 'Engineer', 'Acme', 'https://jobs.lever.co/acme/' || job
from unnest(array['moved', 'good', 'bad', 'cleared', 'noted']) as job;
insert into applications (user_id, posting_id)
select '00000000-0000-0000-0000-0000000000e1', id from postings where board = 'acme';

create temp table job on commit drop as
select p.external_id as name, a.id from applications a join postings p on p.id = a.posting_id;
grant select on job to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0000-0000000000e1", "role": "authenticated"}', true);

update applications set status = 'applied' where id = (select id from job where name = 'moved');
select is((select in_tracker from applications where id = (select id from job where name = 'moved')), false,
  'a status past new takes a job off the Tracker');
update applications set status = 'new' where id = (select id from job where name = 'moved');
select is((select in_tracker from applications where id = (select id from job where name = 'moved')), true,
  'setting a job back to new returns it');

update applications set fit_label = 'good' where id = (select id from job where name = 'good');
select is((select array[status::text, in_tracker::text] from applications where id = (select id from job where name = 'good')),
  array['saved', 'false'], 'rating a new job good saves it and takes it off the Tracker');
select is(
  (select array_agg(status::text order by changed_at, status) from application_events
   where application_id = (select id from job where name = 'good')),
  array['new', 'saved'], 'status history records the save a good rating makes');

update applications set fit_label = 'bad' where id = (select id from job where name = 'bad');
select is((select array[status::text, in_tracker::text] from applications where id = (select id from job where name = 'bad')),
  array['new', 'false'], 'rating a job bad takes it off the Tracker and keeps it new');

update applications set fit_label = 'bad' where id = (select id from job where name = 'cleared');
update applications set fit_label = null where id = (select id from job where name = 'cleared');
select is((select in_tracker from applications where id = (select id from job where name = 'cleared')), true,
  'clearing a new job''s rating returns it');

update applications set in_tracker = false where id = (select id from job where name = 'noted');
update applications set notes = 'Call back' where id = (select id from job where name = 'noted');
select is((select in_tracker from applications where id = (select id from job where name = 'noted')), false,
  'a write without a status or rating leaves a job off the Tracker');
update applications set status = 'new' where id = (select id from job where name = 'noted');
select is((select in_tracker from applications where id = (select id from job where name = 'noted')), false,
  'setting a status a job already has leaves it where it is');

select * from finish();
rollback;
