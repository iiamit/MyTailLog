-- ===========================================================================
-- 0133 — Mechanic links (09 §4.12): revoke and expiry move one way, by RPC.
--
-- 0076's mlink_manage was `for all using (can_edit_aircraft)`, so an editor
-- could `update mechanic_link set created_by = me, revoked_at = null` on a link
-- the owner (or the transfer trigger) had revoked, while their share lasted.
--
-- Now signed-in users may read and create links on aircraft they can edit
-- (created now, unrevoked, as themselves), and nothing else directly. Changes go through:
--   revoke_mechanic_link(aircraft, link): sets revoked_at once; never clears it.
--   shorten_mechanic_link(aircraft, link, expires_at): moves expiry earlier only.
-- The service role keeps full access (the transfer clean-up and /m/[token]).
--
-- Removing someone's share, or lowering it to viewer, revokes the live links
-- they created on that aircraft: they could no longer see or revoke them.
-- ===========================================================================

-- Fail fast (and retry) rather than queue behind a long transaction holding writes.
set local lock_timeout = '5s';

drop policy if exists mlink_manage on mechanic_link;
create policy mlink_read on mechanic_link for select to authenticated
  using (can_edit_aircraft(aircraft_id));
-- created_at <= now(): the 91-day cap is `expires_at <= created_at + 91 days`,
-- so a client-chosen future created_at would buy a link that lasts years.
-- (now() is the transaction start, which is what the column default writes.)
create policy mlink_create on mechanic_link for insert to authenticated
  with check (can_edit_aircraft(aircraft_id) and created_by = auth.uid() and revoked_at is null
              and created_at <= now());
revoke update, delete, truncate, references, trigger on mechanic_link from authenticated;

create or replace function public.revoke_mechanic_link(p_aircraft uuid, p_link uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare before timestamptz; after timestamptz;
begin
  if auth.uid() is null or not can_edit_aircraft(p_aircraft) then
    raise exception 'You don''t have edit access to this aircraft.' using errcode = '42501';
  end if;
  select revoked_at into before from mechanic_link where id = p_link and aircraft_id = p_aircraft for update;
  if not found then return null; end if;
  update mechanic_link set revoked_at = coalesce(revoked_at, now())
   where id = p_link and aircraft_id = p_aircraft returning revoked_at into after;
  return jsonb_build_object('id', p_link, 'revokedAt', after, 'alreadyRevoked', before is not null);
end $$;
revoke all on function public.revoke_mechanic_link(uuid, uuid) from public, anon;
grant execute on function public.revoke_mechanic_link(uuid, uuid) to authenticated, service_role;

create or replace function public.shorten_mechanic_link(p_aircraft uuid, p_link uuid, p_expires_at timestamptz)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare ends timestamptz;
begin
  if auth.uid() is null or not can_edit_aircraft(p_aircraft) then
    raise exception 'You don''t have edit access to this aircraft.' using errcode = '42501';
  end if;
  if p_expires_at is null then raise exception 'Choose when the link ends.' using errcode = '22023'; end if;
  update mechanic_link set expires_at = least(expires_at, greatest(p_expires_at, now()))
   where id = p_link and aircraft_id = p_aircraft returning expires_at into ends;
  if not found then return null; end if;
  return jsonb_build_object('id', p_link, 'expiresAt', ends);
end $$;
revoke all on function public.shorten_mechanic_link(uuid, uuid, timestamptz) from public, anon;
grant execute on function public.shorten_mechanic_link(uuid, uuid, timestamptz) to authenticated, service_role;

-- A share that ends (or drops to viewer) takes the grantee's live links with it.
-- Skips the current owner's links and an aircraft that is itself being deleted.
create or replace function public.revoke_links_on_share_end() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' and new.role = 'editor' and lower(new.invited_email) = lower(old.invited_email) then
    return new;
  end if;
  update mechanic_link l set revoked_at = now()
    from aircraft a, auth.users u
   where l.aircraft_id = old.aircraft_id and a.id = l.aircraft_id
     and l.revoked_at is null and l.created_by = u.id and u.id <> a.owner_id
     and lower(u.email) = lower(old.invited_email);
  return coalesce(new, old);
end $$;
revoke all on function public.revoke_links_on_share_end() from public, anon, authenticated;
create trigger aircraft_share_end_revokes_links after delete or update of role, invited_email on aircraft_share
  for each row execute function revoke_links_on_share_end();
