-- Each run's token counts carry its dollar cost at Claude Haiku 5.5 prices, as the agent saves it from now on.
alter table public.agent_runs disable trigger agent_runs_touch_updated_at;

update public.agent_runs
set usage = usage || jsonb_build_object(
  'cost',
  (
    coalesce((usage ->> 'input_tokens')::numeric, 0) * 0.10
    + coalesce((usage ->> 'output_tokens')::numeric, 0) * 0.50
    + coalesce((usage ->> 'cache_read_input_tokens')::numeric, 0) * 0.01
    + coalesce((usage ->> 'cache_creation_input_tokens')::numeric, 0) * 0.125
  ) / 1000000
  + coalesce((usage ->> 'web_search_requests')::numeric, 0) * 0.01
)
where jsonb_typeof(usage) = 'object' and not usage ? 'cost';

alter table public.agent_runs enable trigger agent_runs_touch_updated_at;
