-- Prepare the replacement RPCs without removing the old web revision's writes.
-- On a live project apply this and the other additive migrations first, deploy
-- the web build that calls these RPCs, then apply 0133 and 0134 after the old
-- revision has drained. Those two migrations close the old direct-write paths.
-- Fresh databases can apply every file in filename order.

set local lock_timeout = '5s';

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

create or replace function resolve_sync_conflict(p_id text, p_resolution text)
returns boolean language plpgsql security definer set search_path=public, pg_temp as $$
declare owner_id uuid:=auth.uid();
begin
  if owner_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if p_resolution is null or p_resolution not in ('take_theirs','discard') then
    raise exception 'Unsupported resolution' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('sync:' || owner_id::text || ':' || p_id,0));
  update sync_mutation set resolution=p_resolution, resolved_at=now()
   where user_id=owner_id and id=p_id and status='conflict' and resolved_at is null;
  return found;
end $$;
revoke all on function resolve_sync_conflict(text,text) from public,anon;
grant execute on function resolve_sync_conflict(text,text) to authenticated;
