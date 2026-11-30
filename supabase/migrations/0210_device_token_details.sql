-- ===========================================================================
-- 0210 — The full device record for push (05 §10.1, NAT-12).
--
-- A phone registers with its app version, locale and IANA time zone as well as
-- its token, so a push can be matched to what the build understands (a category
-- an older build doesn't register would show a notification without its
-- buttons) and support can tell which build a device runs. `updated_at` is the
-- last registration: phones register on every launch, so a stale row is a
-- device that stopped opening the app.
--
-- The account's time zone stays profile.time_zone (14-decisions K4, written by
-- the phones' TimeZoneSync); this is the device's own, kept per device.
--
-- register_device_token keeps its 0059 behaviour (the token moves to the
-- caller, never accumulates a second owner) and takes the new fields as
-- optional arguments, so a call with only token and platform still works. The
-- two-argument version is dropped first so PostgREST never sees two candidates.
-- ===========================================================================

alter table device_token
  add column app_version text check (app_version is null or length(app_version) between 1 and 32),
  add column locale text check (locale is null or length(locale) between 2 and 35),
  add column time_zone text check (time_zone is null or length(time_zone) between 1 and 64),
  add column updated_at timestamptz not null default now();

drop function register_device_token(text, text);

create function register_device_token(
  p_token text,
  p_platform text,
  p_app_version text default null,
  p_locale text default null,
  p_time_zone text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  delete from device_token where token = p_token;
  insert into device_token (token, user_id, platform, app_version, locale, time_zone)
  values (
    p_token, auth.uid(), p_platform,
    -- Out-of-range details are dropped, not refused: a phone that can't register gets no reminders at all.
    case when length(p_app_version) between 1 and 32 then p_app_version end,
    case when length(p_locale) between 2 and 35 then p_locale end,
    case when length(p_time_zone) between 1 and 64 then p_time_zone end
  );
end;
$$;

revoke all on function register_device_token(text, text, text, text, text) from public, anon;
grant execute on function register_device_token(text, text, text, text, text) to authenticated;
