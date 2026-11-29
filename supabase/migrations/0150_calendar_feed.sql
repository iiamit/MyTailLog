-- ===========================================================================
-- 0150 — Private calendar feed of due items (M12.1).
--
-- One revocable, read-only ICS URL per aircraft, served by
-- apps/web/src/app/api/calendar/[token]/route.ts with confirmed due items only
-- and no alarms. The token is 32 random bytes made here, in the database,
-- and returned once to the caller; only sha256(token) is stored, so
-- a leaked database row cannot be turned back into a working URL and the owner
-- cannot copy an old URL again (make a new one). Because the database makes it,
-- no caller can register a token of its own choosing.
--
-- Owner only: making, rotating and revoking go through the two functions below,
-- which check aircraft.owner_id. The owner may read the feed's metadata (never
-- the hash). The feed route reads with the service role.
-- A transfer of ownership revokes the feed, as it revokes record rooms (0068).
-- ===========================================================================

create table calendar_feed (
  id uuid primary key default gen_random_uuid(),
  aircraft_id uuid not null references aircraft(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_fetched_at timestamptz
);
-- At most one live feed per aircraft: making a new one revokes the old.
create unique index calendar_feed_live_idx on calendar_feed (aircraft_id) where revoked_at is null;

alter table calendar_feed enable row level security;
create policy calendar_feed_owner_read on calendar_feed for select to authenticated
  using (exists (select 1 from aircraft a where a.id = aircraft_id and a.owner_id = auth.uid()));
-- No write policies: owners write through rotate/revoke below, the feed route through the service role.

revoke all on calendar_feed from public, anon, authenticated;
grant select (id, aircraft_id, created_at, revoked_at, last_fetched_at) on calendar_feed to authenticated;
grant all on calendar_feed to service_role;

/**
 * Make the aircraft's feed, revoking any live one. Returns the new token once (base64url, 43 characters, the
 * shape apps/web/src/lib/calendarFeed.ts accepts); only its sha256 hex is kept. Core Postgres only (no pgcrypto):
 * the 32 bytes are sha256 over three gen_random_uuid() values, 366 bits from the server's strong random source.
 */
create function rotate_calendar_feed(p_aircraft uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  made calendar_feed%rowtype;
  token text;
begin
  if auth.uid() is null or not exists (select 1 from aircraft where id = p_aircraft and owner_id = auth.uid()) then
    raise exception 'Only the owner can make a calendar feed' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('calendar_feed:' || p_aircraft::text, 0));
  -- Same creation cap as record rooms and mechanic links (09 §4.14): 20 a day per aircraft.
  if (select count(*) from calendar_feed where aircraft_id = p_aircraft and created_at > now() - interval '1 day') >= 20 then
    raise exception 'That''s 20 calendar links today for this aircraft. Try again tomorrow.' using errcode = 'PT429';
  end if;
  update calendar_feed set revoked_at = now() where aircraft_id = p_aircraft and revoked_at is null;
  token := translate(rtrim(encode(sha256(decode(
    replace(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex')), 'base64'), '='), '+/', '-_');
  insert into calendar_feed (aircraft_id, created_by, token_hash)
    values (p_aircraft, auth.uid(), encode(sha256(convert_to(token, 'UTF8')), 'hex')) returning * into made;
  return jsonb_build_object('id', made.id, 'created_at', made.created_at, 'token', token);
end $$;

/** Turn the aircraft's feed off. Returns how many live feeds were revoked (0 or 1). */
create function revoke_calendar_feed(p_aircraft uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if auth.uid() is null or not exists (select 1 from aircraft where id = p_aircraft and owner_id = auth.uid()) then
    raise exception 'Only the owner can turn off a calendar feed' using errcode = '42501';
  end if;
  update calendar_feed set revoked_at = now() where aircraft_id = p_aircraft and revoked_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function rotate_calendar_feed(uuid), revoke_calendar_feed(uuid) from public, anon;
grant execute on function rotate_calendar_feed(uuid), revoke_calendar_feed(uuid) to authenticated, service_role;

-- A new owner doesn't inherit the previous owner's calendar URL.
create function revoke_calendar_feeds_on_transfer() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update calendar_feed set revoked_at = now() where aircraft_id = new.id and revoked_at is null;
  return new;
end $$;
revoke all on function revoke_calendar_feeds_on_transfer() from public, anon, authenticated;

create trigger aircraft_owner_change_revokes_calendar_feed
  after update of owner_id on aircraft
  for each row when (old.owner_id is distinct from new.owner_id)
  execute function revoke_calendar_feeds_on_transfer();
