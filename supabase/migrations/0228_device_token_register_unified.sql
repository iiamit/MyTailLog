-- ===========================================================================
-- 0228 — One register_device_token: device details (0210) and installation binding (0225) together.
--
-- 0210 (NAT-12) replaced the two-argument function with one taking optional
-- app version, locale and time zone. 0225 (PEN-09) then added a three-argument
-- form taking the installation id, and re-created the two-argument form. Applied
-- in order, that left three overloads:
--   * (text, text, text, text, text) still had 0210's body, which moves any
--     token to the caller and ignores the installation binding: calling it by
--     name would take a token bound to another installation;
--   * (text, text) and the five-argument form with its defaults both matched a
--     call with only token and platform, so that call was ambiguous;
--   * a call with details and an installation id matched nothing.
--
-- This drops all three and defines one function with 0225's rules and 0210's
-- details. The details come before the installation id so 0210's positional
-- calls keep their meaning; callers that send the installation id (the web
-- route, PostgREST) name it.
-- ===========================================================================

drop function if exists register_device_token(text, text);
drop function if exists register_device_token(text, text, uuid);
drop function if exists register_device_token(text, text, text, text, text);

create function register_device_token(
  p_token text,
  p_platform text,
  p_app_version text default null,
  p_locale text default null,
  p_time_zone text default null,
  p_installation uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  bound uuid;
  holder uuid;
  provisional boolean;
  existed boolean;
  new_installation uuid;
  new_provisional boolean;
begin
  if me is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  select installation_id, user_id, binding_provisional into bound, holder, provisional
    from device_token where token = p_token for update;
  existed := found;
  -- 0225: a token firmly bound to an installation moves only to a caller sending that installation id, or stays with
  -- the account that holds it.
  if existed and bound is not null and not provisional
     and bound is distinct from p_installation and holder is distinct from me then
    raise exception 'This device token is registered to another installation.' using errcode = '42501';
  end if;

  new_installation := coalesce(p_installation, case when holder = me then bound end);
  new_provisional := case
    when not existed then false
    when holder = me then provisional
    when bound is not null and not provisional and bound = p_installation then false
    else true
  end;

  if p_installation is not null then
    delete from device_token where installation_id = p_installation and token <> p_token;
  end if;
  delete from device_token where token = p_token;
  insert into device_token (token, user_id, platform, installation_id, binding_provisional, app_version, locale, time_zone)
  values (
    p_token, me, p_platform, new_installation, new_provisional,
    -- 0210: out-of-range details are dropped, not refused: a phone that can't register gets no reminders at all.
    case when length(p_app_version) between 1 and 32 then p_app_version end,
    case when length(p_locale) between 2 and 35 then p_locale end,
    case when length(p_time_zone) between 1 and 64 then p_time_zone end
  );
end;
$$;

revoke all on function register_device_token(text, text, text, text, text, uuid) from public, anon;
grant execute on function register_device_token(text, text, text, text, text, uuid) to authenticated;
