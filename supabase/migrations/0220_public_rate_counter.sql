-- ===========================================================================
-- 0220 — One rate-limit counter for every app instance (PEN-04).
--
-- The account-free links (/r record rooms, /m mechanic links) cap each visitor
-- at a number of requests per minute (09 §4.14). The counter lived in each
-- Cloud Run instance's memory, so the cap multiplied with the instance count.
-- This table holds one fixed window per key instead; the app calls
-- public_rate_hit() through the service role on every public-link request.
--
-- Keys are opaque to the database: the app passes a purpose prefix and a hash
-- of the visitor's IP salted per day (lib/publicLinkGate.ts, lib/recordRoom.ts),
-- never the IP itself. Rows older than a day are swept as the function runs.
--
-- Service role only.
-- ===========================================================================

create table public_rate_counter (
  key text primary key check (length(key) between 1 and 200),
  window_start timestamptz not null,
  hits integer not null check (hits > 0)
);
alter table public_rate_counter enable row level security;
revoke all on public_rate_counter from public, anon, authenticated;
grant all on public_rate_counter to service_role;

/** Count one request for p_key. 0 when it is within p_limit for the current window, else the seconds until the window resets. */
create function public_rate_hit(p_key text, p_limit integer, p_window_seconds integer)
returns integer language plpgsql security definer set search_path = public as $$
declare
  ts timestamptz := clock_timestamp();
  span interval;
  r public_rate_counter;
begin
  if p_key is null or p_limit is null or p_limit < 1 or p_window_seconds is null
     or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'public_rate_hit: bad arguments' using errcode = '22023';
  end if;
  span := make_interval(secs => p_window_seconds);
  insert into public_rate_counter as c (key, window_start, hits) values (p_key, ts, 1)
  on conflict (key) do update
    set window_start = case when c.window_start + span <= ts then ts else c.window_start end,
        hits = case when c.window_start + span <= ts then 1 else least(c.hits + 1, 1000000) end
  returning * into r;
  -- Keep the table small without a scheduled job: about one call in a hundred sweeps stale windows.
  if random() < 0.01 then
    delete from public_rate_counter where window_start < ts - interval '1 day';
  end if;
  if r.hits <= p_limit then
    return 0;
  end if;
  return greatest(1, ceil(extract(epoch from (r.window_start + span - ts)))::integer);
end $$;
revoke all on function public_rate_hit(text, integer, integer) from public, anon, authenticated;
grant execute on function public_rate_hit(text, integer, integer) to service_role;
