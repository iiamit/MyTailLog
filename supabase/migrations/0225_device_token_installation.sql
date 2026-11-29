-- ===========================================================================
-- Push tokens bound to an app installation (PEN-09).
--
-- The apps send an installation id with each push registration: a random UUID
-- each install generates once and keeps in the Keychain / Keystore, the same
-- across the accounts signed in on that phone. A token registered with an
-- installation id belongs to that installation.
--
-- Rules, in register_device_token(p_token, p_platform, p_installation):
--   * A token firmly bound to an installation moves to another account only
--     when the caller sends that same installation id (the hand-off on one
--     phone). The account holding it may always re-register it (a reinstall
--     that lost its Keychain / Keystore id). Anyone else gets
--     insufficient_privilege and the row stays.
--   * A binding is firm when the token is first registered with the
--     installation id, or when the account that registered the token binds
--     it. A row that came from taking a token another account held without an
--     installation id is provisional (binding_provisional), and stays so when
--     its new holder later binds it: the next registration may take it, so
--     the device that really holds the token is never locked out by a binding
--     made before it.
--   * Registering without an installation id works as it did before 0225 for
--     any token that is not firmly bound.
--   * An installation keeps one token: registering a new token for it removes
--     its old one, whichever account held it.
-- The two-argument form registers without an installation id under the same
-- rules.
-- ===========================================================================

alter table device_token add column if not exists installation_id uuid;
alter table device_token add column if not exists binding_provisional boolean not null default false;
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
  if existed and bound is not null and not provisional
     and bound is distinct from p_installation and holder is distinct from me then
    raise exception 'This device token is registered to another installation.' using errcode = '42501';
  end if;

  new_installation := coalesce(p_installation, case when holder = me then bound end);
  new_provisional := case
    -- a token nobody held: the caller registering it owns it
    when not existed then false
    -- the holder keeps its binding as it was (firm stays firm, provisional stays provisional)
    when holder = me then provisional
    -- the hand-off on one phone: same installation, firmly bound
    when bound is not null and not provisional and bound = p_installation then false
    -- taken from another account's unbound or provisional row: not a lock
    else true
  end;

  if p_installation is not null then
    delete from device_token where installation_id = p_installation and token <> p_token;
  end if;
  delete from device_token where token = p_token;
  insert into device_token (token, user_id, platform, installation_id, binding_provisional)
  values (p_token, me, p_platform, new_installation, new_provisional);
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
