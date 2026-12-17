-- Deploy before the application. Existing RLS and service-only writes are unchanged.
alter table public.ai_usage add column billing_metadata jsonb;
comment on column public.ai_usage.billing_metadata is
  'Provider cache counts, response ID, tier, payer and standard_cost_usd before sponsorship. cost_usd is the budget charge estimate.';

-- Correct only the exact legacy $15/$75 calculation for versions priced $5/$25.
-- Historical cache/tier data was not retained; do not fabricate it or alter OpenAI costs.
update public.ai_usage
set cost_usd = (input_tokens * 5::numeric + output_tokens * 25::numeric) / 1000000,
    billing_metadata = jsonb_build_object(
      'standard_cost_usd', (input_tokens * 5::numeric + output_tokens * 25::numeric) / 1000000,
      'historical_reprice', 'opus_4_5_to_4_8_standard_rates',
      'repriced_at', now(),
      'previous_cost_usd', cost_usd)
where billing_metadata is null
  and provider = 'anthropic'
  and model ~ '^claude-opus-4-[5-8](-|$)'
  and abs(cost_usd - (input_tokens * 15::numeric + output_tokens * 75::numeric) / 1000000) <= 0.000001;
