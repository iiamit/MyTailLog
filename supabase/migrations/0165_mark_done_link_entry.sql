-- ===========================================================================
-- 0165 — Mark done can link an existing logbook entry (06 M-STATUS-06, NAT-03).
--
-- The phones' Mark done sheet has "Link the logbook entry": the completion
-- points at an entry already on the aircraft instead of writing a new one.
-- p_completion may now carry log_entry_id. A new entry written by this call
-- (the VOR record, p_entry) still wins; a linked entry must belong to the same
-- aircraft, checked before anything is written. Same signature, so the sync
-- ledger's dispatch (0134) and the grants are unchanged.
-- ===========================================================================

create or replace function mark_maintenance_done(p_aircraft uuid,p_item uuid,p_base timestamptz,p_patch jsonb,p_reading jsonb,p_entry jsonb,p_completion jsonb default null)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare result jsonb; reading hours_reading%rowtype; entry log_entry%rowtype; completion item_completion%rowtype; visit_item planned_visit_item%rowtype;
begin
  perform pg_advisory_xact_lock(129737019,1);
  if not can_edit_aircraft(p_aircraft) then raise exception 'Aircraft not editable' using errcode='42501'; end if;
  if p_patch ?| array['kind','label','interval_months','interval_hours','regulatory'] then raise exception 'Invalid completion patch'; end if;
  if p_entry is not null then
    select * into entry from jsonb_populate_record(null::log_entry,p_entry);
    if not exists(select 1 from logbook where id=entry.logbook_id and aircraft_id=p_aircraft) then raise exception 'Logbook is not on aircraft'; end if;
    if entry.tach<0 or entry.hobbs<0 then raise exception 'Readings cannot be negative'; end if;
  end if;
  if p_completion is not null then
    select * into completion from jsonb_populate_record(null::item_completion,p_completion);
    if p_entry is null and completion.log_entry_id is not null
      and not exists(select 1 from log_entry where id=completion.log_entry_id and aircraft_id=p_aircraft) then
      raise exception 'Entry is not on aircraft';
    end if;
  end if;
  result := write_record('maintenance_item',p_aircraft,p_item,p_base,p_patch,false);
  if result->>'status'<>'ok' then return result; end if;
  if p_reading is not null then
    select * into reading from jsonb_populate_record(null::hours_reading,p_reading);
    if reading.reading_date is null or reading.tach<0 or reading.hobbs<0 or reading.airframe<0 then raise exception 'Invalid meter reading'; end if;
    insert into hours_reading(id,aircraft_id,reading_date,hobbs,tach,airframe,source,synced_by,external_ref)
      values(reading.id,p_aircraft,reading.reading_date,reading.hobbs,reading.tach,reading.airframe,'manual',auth.uid(),reading.id::text)
      on conflict(id) do nothing;
  end if;
  if p_entry is not null then
    insert into log_entry(id,aircraft_id,logbook_id,entry_date,tach,hobbs,description,work_performed,signature_name,owner_confirmed)
      values(entry.id,p_aircraft,entry.logbook_id,entry.entry_date,entry.tach,entry.hobbs,entry.description,entry.work_performed,entry.signature_name,true)
      on conflict(id) do nothing;
  end if;
  if p_completion is not null then
    insert into item_completion(id,aircraft_id,maintenance_item_id,done_date,done_hours,meter,source,log_entry_id,created_by)
      values(completion.id,p_aircraft,p_item,completion.done_date,completion.done_hours,completion.meter,completion.source,
        case when p_entry is not null then entry.id else completion.log_entry_id end,auth.uid());
    select * into visit_item from planned_visit_item where aircraft_id=p_aircraft and item_key='mx:' || p_item and done_completion_id is null for update;
    if found then
      update planned_visit_item set done_completion_id=completion.id where id=visit_item.id;
      update item_completion set visit_id=visit_item.visit_id where id=completion.id;
      update planned_visit set status='done' where id=visit_item.visit_id and status='awaiting_records'
        and not exists(select 1 from planned_visit_item where visit_id=visit_item.visit_id and done_completion_id is null and item_key not like 'squawk:%');
      if exists(select 1 from planned_visit where id=visit_item.visit_id and status='done') then
        delete from planned_visit_item where visit_id=visit_item.visit_id and done_completion_id is null;
      end if;
    end if;
  end if;
  return result;
end $$;
