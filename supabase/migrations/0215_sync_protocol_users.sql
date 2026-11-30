-- ===========================================================================
-- 0215 — Distinct users per day on sync v1 (the Capacitor app) and sync v2
-- (the native apps), counted first-party (REL-06, the dated Capacitor sunset).
--
-- One row per user, protocol and UTC day, written when that user pulls. Only
-- the account id is kept, never a device id, IP address, user agent or app
-- version, and no third party is involved. Rows go with the account (cascade)
-- and are pruned after 400 days. /admin reads only the daily totals in
-- admin_sync_protocol_daily (service role).
-- ===========================================================================

create table sync_protocol_user_day (
  day date not null,
  protocol text not null check (protocol in ('v1', 'v2')),
  user_id uuid not null references auth.users (id) on delete cascade,
  primary key (day, protocol, user_id)
);

create index sync_protocol_user_day_user on sync_protocol_user_day (user_id);

alter table sync_protocol_user_day enable row level security;
revoke all on sync_protocol_user_day from anon, authenticated;
grant select on sync_protocol_user_day to service_role;

-- The pull routes call this with the caller's own session: it records auth.uid() and nothing else, so one user
-- can't count another, and repeat pulls on the same day change nothing.
create function note_sync_protocol(p_protocol text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  added integer;
begin
  if auth.uid() is null then
    raise exception 'Not signed in.' using errcode = '42501';
  end if;
  if p_protocol is null or p_protocol not in ('v1', 'v2') then
    raise exception 'Unknown sync protocol.' using errcode = '22023';
  end if;
  insert into sync_protocol_user_day (day, protocol, user_id)
  values ((now() at time zone 'utc')::date, p_protocol, auth.uid())
  on conflict do nothing;
  get diagnostics added = row_count;
  -- Once per user and day at most: keep 400 days, enough to compare a year either side of the sunset.
  if added > 0 then
    delete from sync_protocol_user_day where day < (now() at time zone 'utc')::date - 400;
  end if;
end;
$$;

revoke all on function note_sync_protocol(text) from public, anon;
grant execute on function note_sync_protocol(text) to authenticated;

create view admin_sync_protocol_daily as
select
  day,
  count(*) filter (where protocol = 'v1')::bigint as v1_users,
  count(*) filter (where protocol = 'v2')::bigint as v2_users
from sync_protocol_user_day
group by day;

revoke all on admin_sync_protocol_daily from anon, authenticated;
grant select on admin_sync_protocol_daily to service_role;
