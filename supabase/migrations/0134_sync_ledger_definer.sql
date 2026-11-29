-- ===========================================================================
-- 0134 — The push ledger is written only by the sync functions (09 §5.5).
--
-- 0086 granted insert and update on sync_mutation to authenticated under a
-- self-only policy, so a client could pre-insert status 'ok' for a mutation id
-- and the push would answer "replayed" without applying it. Now:
--   * authenticated keeps SELECT (the push reads its ledger, and the conflict
--     list), and loses INSERT, UPDATE and DELETE;
--   * record_sync_result() and the new resolve_sync_conflict() are SECURITY
--     DEFINER with a fixed search_path and act only on auth.uid()'s rows;
--   * apply_sync_write() stays SECURITY INVOKER on purpose. Every write it
--     dispatches (write_record, merge_log_entry, ...) relies on the caller's
--     RLS; inside a definer function they would run as the table owner and
--     bypass it, and PostgreSQL refuses SET ROLE inside a definer function.
--     Its receipt is stored by sync_private.store_ok_receipt(), a definer
--     helper in a schema PostgREST does not expose (supabase/config.toml
--     api.schemas), which stores a receipt only for the mutation that
--     apply_sync_write is running in the same transaction.
--
-- Left open, on purpose: record_sync_result() still stores an `ok` receipt for
-- the writes that don't run inside apply_sync_write (the push route calls it
-- with the user's own JWT), so a client calling that RPC directly can still
-- mark one of its own mutation ids as done. That only harms the caller's own
-- change. Closing it means writing receipts with the service role instead.
-- ===========================================================================

-- Fail fast (and retry) rather than queue behind a long transaction holding writes.
set local lock_timeout = '5s';

create schema if not exists sync_private;
revoke all on schema sync_private from public, anon;
grant usage on schema sync_private to authenticated, service_role;

create or replace function sync_private.store_ok_receipt(p_mutation jsonb, p_row jsonb, p_prior_status text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare owner_id uuid := auth.uid(); mutation_id text := p_mutation->>'id';
begin
  if owner_id is null or mutation_id is null
     or current_setting('mtl.sync_apply', true) is distinct from owner_id::text || ':' || mutation_id then
    raise exception 'Receipts are recorded by apply_sync_write' using errcode = '42501';
  end if;
  insert into sync_mutation(user_id,id,aircraft_id,type,status,base,response,request,resolved_at,resolution)
    values(owner_id,mutation_id,(p_mutation->>'aircraftId')::uuid,p_mutation->>'type','ok',(p_mutation->>'base')::timestamptz,
      jsonb_build_object('id',mutation_id,'status','ok','row',p_row),p_mutation,
      case when p_prior_status='conflict' then now() else null end,
      case when p_prior_status='conflict' then coalesce(p_mutation->>'resolution','keep_mine') else null end)
  on conflict(user_id,id) do update set status='ok',response=excluded.response,request=excluded.request,
    base=excluded.base,error=null,code=null,resolved_at=excluded.resolved_at,resolution=excluded.resolution;
end $$;
revoke all on function sync_private.store_ok_receipt(jsonb, jsonb, text) from public, anon;
grant execute on function sync_private.store_ok_receipt(jsonb, jsonb, text) to authenticated;

-- 0119's body. The receipt read takes no row lock; the receipt write goes through the helper.
create or replace function apply_sync_write(p_mutation jsonb, p_operation text, p_arguments jsonb)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare prior sync_mutation; outcome jsonb; owner_id uuid := auth.uid(); mutation_id text := p_mutation->>'id';
  aircraft uuid := (p_mutation->>'aircraftId')::uuid;
begin
  if owner_id is null or mutation_id is null or length(mutation_id) not between 1 and 64 then
    raise exception 'Authenticated mutation required' using errcode='42501';
  end if;
  if coalesce(p_arguments->>'p_aircraft',p_arguments->>'target_aircraft') is distinct from aircraft::text then
    raise exception 'Mutation aircraft mismatch' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(129737019,1);
  perform pg_advisory_xact_lock(hashtextextended('sync:' || owner_id::text || ':' || mutation_id,0));
  perform set_config('mtl.sync_apply',owner_id::text || ':' || mutation_id,true);
  -- The advisory lock above serializes this mutation id; the read needs no row lock (no UPDATE grant).
  select * into prior from sync_mutation where user_id=owner_id and id=mutation_id;
  if prior.status='ok' then
    if prior.request is not null and (prior.request->>'type' is distinct from p_mutation->>'type'
      or prior.request->'payload' is distinct from p_mutation->'payload' or prior.aircraft_id is distinct from aircraft) then
      raise exception 'Mutation ID already used for another change' using errcode='22023';
    end if;
    return coalesce(prior.response,jsonb_build_object('status','ok','row',null));
  end if;
  case p_operation
    when 'review_page_details' then
      outcome := review_page_details(aircraft,(p_arguments->>'p_page')::uuid,(p_arguments->>'p_base')::timestamptz,p_arguments->'p_decision');
    when 'write_record' then
      outcome := write_record(p_arguments->>'p_table',aircraft,(p_arguments->>'p_id')::uuid,
        (p_arguments->>'p_base')::timestamptz,nullif(p_arguments->'p_patch','null'::jsonb),(p_arguments->>'p_delete')::boolean);
    when 'merge_log_entry' then
      outcome := merge_log_entry(aircraft,(p_arguments->>'p_head')::uuid,(p_arguments->>'p_tail')::uuid,
        (p_arguments->>'p_head_base')::timestamptz,(p_arguments->>'p_tail_base')::timestamptz,p_arguments->'p_fields');
    when 'mark_maintenance_done' then
      outcome := mark_maintenance_done(aircraft,(p_arguments->>'p_item')::uuid,(p_arguments->>'p_base')::timestamptz,
        p_arguments->'p_patch',nullif(p_arguments->'p_reading','null'::jsonb),nullif(p_arguments->'p_entry','null'::jsonb),
        nullif(p_arguments->'p_completion','null'::jsonb));
    when 'save_service_provider' then
      outcome := save_service_provider(aircraft,(p_arguments->>'p_id')::uuid,(p_arguments->>'p_base')::timestamptz,p_arguments->'p_fields');
    when 'save_planned_visit' then
      outcome := save_planned_visit(aircraft,(p_arguments->>'p_visit')::uuid,(p_arguments->>'p_base')::timestamptz,p_arguments->'p_patch',
        array(select jsonb_array_elements_text(p_arguments->'p_add')),array(select jsonb_array_elements_text(p_arguments->'p_remove')));
    when 'set_expected_hours_checked' then
      outcome := set_expected_hours_checked(aircraft,(p_arguments->>'hours_per_week')::numeric,(p_arguments->>'p_base')::timestamptz);
    when 'confirm_clean_entries' then
      outcome := confirm_clean_entries(aircraft,p_arguments->'p_versions');
    when 'create_squawk' then
      outcome := create_squawk(aircraft,p_arguments->'p_fields',array(select jsonb_array_elements_text(p_arguments->'p_photos')));
    when 'create_planned_visit' then
      outcome := create_planned_visit(aircraft,p_arguments->'p_visit',array(select jsonb_array_elements_text(p_arguments->'p_keys')));
    when 'seed_maintenance_items' then
      outcome := seed_maintenance_items(aircraft,p_arguments->'p_items');
    when 'insert_records' then
      outcome := insert_records(p_arguments->>'p_table',aircraft,p_arguments->'p_rows',
        p_arguments->>'p_conflict',coalesce((p_arguments->>'p_ignore')::boolean,false));
    when 'retire_component' then
      outcome := retire_component(aircraft,(p_arguments->>'p_id')::uuid,(p_arguments->>'p_base')::timestamptz,
        (p_arguments->>'p_date')::date,(p_arguments->>'p_entry')::uuid);
    when 'confirm_equipment_proposals' then
      outcome := confirm_equipment_proposals(aircraft,array(select jsonb_array_elements_text(p_arguments->'p_ids'))::uuid[],
        coalesce((p_arguments->>'p_dismiss')::boolean,false));
    when 'change_pages' then
      outcome := change_pages(aircraft,array(select jsonb_array_elements_text(p_arguments->'p_ids'))::uuid[],
        p_arguments->>'p_action',(p_arguments->>'p_book')::uuid);
    else raise exception 'Unsupported transactional write';
  end case;
  if outcome->>'status'='ok' then
    perform sync_private.store_ok_receipt(p_mutation,outcome->'row',prior.status);
  end if;
  return outcome;
end $$;
revoke all on function apply_sync_write(jsonb,text,jsonb) from public,anon;
grant execute on function apply_sync_write(jsonb,text,jsonb) to authenticated;

-- 0110's body, now as definer: it only touches the caller's own ledger rows.
create or replace function record_sync_result(p_mutation jsonb,p_result jsonb,p_resolution text default null)
returns jsonb language plpgsql security definer set search_path=public, pg_temp as $$
declare recorded sync_mutation; owner_id uuid:=auth.uid();
begin
  if owner_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('sync:' || owner_id::text || ':' || (p_mutation->>'id'),0));
  select * into recorded from sync_mutation where user_id=owner_id and id=p_mutation->>'id' for update;
  if recorded.status='ok' and recorded.request is not null and
    (recorded.request->>'type' is distinct from p_mutation->>'type' or recorded.request->'payload' is distinct from p_mutation->'payload'
      or recorded.aircraft_id is distinct from (p_mutation->>'aircraftId')::uuid) then
    raise exception 'Mutation ID already used for another change' using errcode='22023';
  end if;
  insert into sync_mutation(user_id,id,aircraft_id,type,status,base,error,code,response,request)
    values(owner_id,p_mutation->>'id',(p_mutation->>'aircraftId')::uuid,p_mutation->>'type',p_result->>'status',
      (p_mutation->>'base')::timestamptz,left(p_result->>'error',1000),p_result->>'code',p_result,p_mutation)
  on conflict(user_id,id) do update set status=excluded.status,base=excluded.base,error=excluded.error,
    code=excluded.code,response=excluded.response,request=excluded.request,
    resolved_at=case when sync_mutation.status='conflict' and excluded.status='ok' then now() else sync_mutation.resolved_at end,
    resolution=case when sync_mutation.status='conflict' and excluded.status='ok' then coalesce(p_resolution,'keep_mine') else sync_mutation.resolution end
    where sync_mutation.status<>'ok';
  select * into recorded from sync_mutation where user_id=owner_id and id=p_mutation->>'id';
  return recorded.response;
end $$;
revoke all on function record_sync_result(jsonb,jsonb,text) from public,anon;
grant execute on function record_sync_result(jsonb,jsonb,text) to authenticated;

-- "Take theirs" or discard (lib/sync/v2.ts resolveConflict): closes the caller's own open conflict.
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

revoke insert, update, delete, truncate, references, trigger on sync_mutation from authenticated;
grant select on sync_mutation to authenticated;
