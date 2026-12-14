-- Answers say how much of a requirement the user has (has, partly or lacks) in `level`, replacing the yes or no in `has`.
update public.applications
set gap_answers = (
  select jsonb_object_agg(
    requirement,
    jsonb_build_object('level', case when (answer ->> 'has')::boolean then 'has' else 'lacks' end, 'note', answer -> 'note')
  )
  from jsonb_each(gap_answers) as answers (requirement, answer)
)
where gap_answers <> '{}'::jsonb;
