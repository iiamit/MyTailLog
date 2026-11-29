-- ===========================================================================
-- Push tokens bound to an app installation (PEN-09).
--
-- register_device_token (0059) let any signed-in account claim a push token it
-- knew, so someone holding another person's token could take that phone's
-- reminders off them (and send their own to it). The apps now send an
-- installation id: a random UUID each install generates once and keeps in the
-- Keychain / Keystore, the same across the accounts signed in on that phone.
--
-- Rules, in register_device_token(p_token, p_platform, p_installation):
--   * A token already bound to an installation moves only to a caller sending
--     that same installation id (the hand-off on one phone still works). Any
--     other caller is refused with insufficient_privilege, and the row stays.
--   * A token with no installation yet (rows from before this migration, or an
--     app that does not send one) is claimed as before and, when the caller
--     sends one, bound to it from then on.
--   * An installation keeps one token: registering a new token for it removes
--     its old one, whichever account held it.
-- The two-argument form stays for apps that have not updated; it registers
-- without an installation id under the same rules.
-- ===========================================================================

alter table device_token add column if not exists installation_id uuid;
create index if not exists device_token_installation_idx on device_token (installation_id)
  where installation_id is not null;

create or replace function register_device_token(p_token text, p_platform text, p_installation uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  bound uuid;
  holder uuid;
begin
  if me is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  select installation_id, user_id into bound, holder from device_token where token = p_token for update;
  if bound is not null and bound is distinct from p_installation and holder is distinct from me then
    raise exception 'This device token is registered to another installation.' using errcode = '42501';
  end if;
  if p_installation is not null then
    delete from device_token where installation_id = p_installation and token <> p_token;
  end if;
  delete from device_token where token = p_token;
  insert into device_token (token, user_id, platform, installation_id)
  values (p_token, me, p_platform, coalesce(p_installation, case when holder = me then bound end));
end;
$$;

create or replace function register_device_token(p_token text, p_platform text)
returns void
language sql
security definer
set search_path = public
as $$
  select register_device_token(p_token, p_platform, null::uuid);
$$;

revoke all on function register_device_token(text, text, uuid) from public, anon;
grant execute on function register_device_token(text, text, uuid) to authenticated;
revoke all on function register_device_token(text, text) from public, anon;
grant execute on function register_device_token(text, text) to authenticated;
