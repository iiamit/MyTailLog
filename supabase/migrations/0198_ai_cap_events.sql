-- ===========================================================================
-- 0198 — Record when the shared AI budget runs out (GRO-13, M8).
--
-- AI stays free with a published cap: when the shared key's daily dollar
-- ceiling is reached, reading pauses for everyone without their own key. The
-- operator needs to know when that happens and for how long. One row per UTC
-- day and kind: when it was first hit, the last time a request met it, how many
-- requests did, and the spend and ceiling at the last hit. The admin page shows
-- the recent rows; the app logs each first hit of a day and can email it.
--
-- Service role only: the AI gate writes it through record_ai_cap_hit(), which
-- returns true for the first hit of the day (so the alert fires once a day).
-- ===========================================================================

create table ai_cap_event (
  day date not null,
  kind text not null check (kind in ('shared_daily_usd', 'user_daily_calls')),
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  hits integer not null default 1 check (hits > 0),
  spent_usd numeric(10, 4),
  ceiling_usd numeric(10, 4),
  primary key (day, kind)
);
alter table ai_cap_event enable row level security;
revoke all on ai_cap_event from public, anon, authenticated;
grant all on ai_cap_event to service_role;

/** Count one request that met a cap today (UTC). True when it is the first of the day for that kind. */
create function record_ai_cap_hit(p_kind text, p_spent numeric default null, p_ceiling numeric default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare first_today boolean;
begin
  insert into ai_cap_event (day, kind, spent_usd, ceiling_usd)
    values ((now() at time zone 'utc')::date, p_kind, p_spent, p_ceiling)
  on conflict (day, kind) do update
    set hits = ai_cap_event.hits + 1, last_at = now(),
        spent_usd = coalesce(excluded.spent_usd, ai_cap_event.spent_usd),
        ceiling_usd = coalesce(excluded.ceiling_usd, ai_cap_event.ceiling_usd)
  returning (xmax = 0) into first_today;
  return first_today;
end $$;
revoke all on function record_ai_cap_hit(text, numeric, numeric) from public, anon, authenticated;
grant execute on function record_ai_cap_hit(text, numeric, numeric) to service_role;
