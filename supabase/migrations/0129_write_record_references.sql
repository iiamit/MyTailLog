-- ===========================================================================
-- 0129 — write_record(): guarded references only, and the time check table name.
--
-- The generic compare-and-write let an editor patch any column but the
-- identity ones, including references such as log_entry.logbook_id or
-- page_id. 0128's guards now refuse a cross-aircraft target on every write
-- path; on top of that, write_record() refuses to patch a reference to an
-- aircraft-scoped table unless a guard checks that column, so a reference
-- column added later can't be moved through the generic writer before it has
-- one. References to shared rows (ad_reference_id) and user attribution
-- (status_set_by) are unaffected.
--
-- The allow-list named `time_check`; the table is time_check_dismissal (0081).
-- Same signature, grants and body otherwise as 0108.
-- ===========================================================================

create or replace function public.write_record(p_table text,p_aircraft uuid,p_id uuid,p_base timestamptz,p_patch jsonb default null,p_delete boolean default false)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare old_row jsonb; changed jsonb; cols text; unguarded text;
begin
  perform pg_advisory_xact_lock(129737019,1);
  if p_table not in ('log_entry','page','hours_reading','meter_reset','maintenance_item','ad_compliance','component','squawk','squawk_photo','oil_addition','document','weight_balance','planned_visit','service_provider','logbook_gap','time_check_dismissal','aircraft') then raise exception 'Unsupported record table'; end if;
  execute format('select to_jsonb(t) from public.%I t where id=$1 and %I=$2 for update',p_table,case when p_table='aircraft' then 'id' else 'aircraft_id' end) into old_row using p_id,p_aircraft;
  if old_row is null then return jsonb_build_object('status','error','message','Record no longer exists or is not editable','httpStatus',404); end if;
  if p_base is null or (old_row->>'updated_at')::timestamptz<>p_base then return jsonb_build_object('status','conflict','row',old_row); end if;
  if p_delete then
    execute format('delete from public.%I where id=$1 returning to_jsonb(%I.*)',p_table,p_table) into changed using p_id;
  else
    if p_patch is null or p_patch ?| array['id','aircraft_id','owner_id','created_at','updated_at'] then raise exception 'Invalid record patch'; end if;
    -- A reference to another aircraft-scoped row is patchable only when a guard checks it.
    select min(k) into unguarded
      from jsonb_object_keys(p_patch) k
      join pg_attribute a on a.attrelid=format('public.%I',p_table)::regclass and a.attname=k and not a.attisdropped
      join pg_constraint c on c.conrelid=a.attrelid and c.contype='f' and a.attnum=any(c.conkey)
     where exists(select 1 from pg_attribute r where r.attrelid=c.confrelid and r.attname='aircraft_id' and not r.attisdropped)
       and not aircraft_link_guarded(p_table,k);
    if unguarded is not null then raise exception 'Invalid record patch: % cannot be changed here',unguarded using errcode='42501'; end if;
    select string_agg(format('%I',key),',') into cols from jsonb_object_keys(p_patch) key;
    if cols is null then return jsonb_build_object('status','ok','row',old_row); end if;
    execute format('update public.%I set (%s)=(select %s from jsonb_populate_record(null::public.%I,$1)) where id=$2 returning to_jsonb(%I.*)',p_table,cols,cols,p_table,p_table)
      into changed using old_row||p_patch,p_id;
  end if;
  if changed is null then return jsonb_build_object('status','error','message','Record is not editable','httpStatus',403); end if;
  return jsonb_build_object('status','ok','row',case when p_delete then null else changed end);
end $$;
revoke all on function public.write_record(text,uuid,uuid,timestamptz,jsonb,boolean) from public,anon;
grant execute on function public.write_record(text,uuid,uuid,timestamptz,jsonb,boolean) to authenticated;
