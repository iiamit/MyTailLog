-- ===========================================================================
-- Provenance for AI-derived rows (PEN-11, M9).
--
-- Every row written from a model's answer records the model that answered and
-- the prompt version that asked ("maintenance@2": prompt id and revision, see
-- apps/web/src/lib/extraction/promptSafety.ts), so a bad model or prompt can be
-- traced to exactly the rows it wrote and those can be re-read.
--
--   log_entry            already has extraction_model; adds ai_prompt_version
--   item_completion      maintenance-scan completions (source 'extraction')
--   equipment_proposal   pending equipment proposals
--   scanned_document     classified A&P documents
--   oil_analysis_sample  oil reports read from a lab PDF or photo
--   aircraft_inbox       the proposal shown for review
--   maintenance_item     the scan's write of last_done_* / next_due_* (with
--                        ai_updated_at); cleared by a trigger when anyone else
--                        later changes those dates or hours, so the columns
--                        always describe the values the item shows now
--
-- Rows from before this migration, and rows people typed, keep null. Nothing
-- here changes who can read or write these tables.
--
-- The values are supplied by the writer (the web app, or any editor calling
-- complete_inbox_analysis): they trace what the app did, they are not an audit
-- control and nothing is authorized from them.
-- ===========================================================================

alter table log_entry add column if not exists ai_prompt_version text;
alter table item_completion add column if not exists ai_model text, add column if not exists ai_prompt_version text;
alter table equipment_proposal add column if not exists ai_model text, add column if not exists ai_prompt_version text;
alter table scanned_document add column if not exists ai_model text, add column if not exists ai_prompt_version text;
alter table oil_analysis_sample add column if not exists ai_model text, add column if not exists ai_prompt_version text;
alter table aircraft_inbox add column if not exists ai_model text, add column if not exists ai_prompt_version text;
alter table maintenance_item add column if not exists ai_model text, add column if not exists ai_prompt_version text,
  add column if not exists ai_updated_at timestamptz;

-- A change to the item's last-done or next-due values that doesn't come with a
-- fresh ai_updated_at (a person's edit, a completion recorded by hand, another
-- trigger) drops the scan's provenance: the values are no longer the model's.
create or replace function public.maintenance_item_clear_ai_provenance() returns trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
begin
  if (new.last_done_date, new.last_done_hours, new.next_due_date, new.next_due_hours)
       is distinct from (old.last_done_date, old.last_done_hours, old.next_due_date, old.next_due_hours)
     and new.ai_updated_at is not distinct from old.ai_updated_at then
    new.ai_model := null;
    new.ai_prompt_version := null;
    new.ai_updated_at := null;
  end if;
  return new;
end $$;
drop trigger if exists maintenance_item_clear_ai_provenance on maintenance_item;
create trigger maintenance_item_clear_ai_provenance before update on maintenance_item
  for each row execute function public.maintenance_item_clear_ai_provenance();
revoke all on function public.maintenance_item_clear_ai_provenance() from public, anon, authenticated;

-- The page reader's entries carry their prompt version through (unchanged otherwise from 0120).
create or replace function public.replace_page_extraction(p_page uuid, p_started_at timestamp with time zone, p_entries jsonb, p_state jsonb, p_stickers uuid[] DEFAULT '{}'::uuid[]) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
declare p public.page; item jsonb;
begin
  perform pg_advisory_xact_lock(129737019,1);
  select * into p from page where id = p_page for update;
  if p.id is null or (current_user<>'service_role' and not can_edit_aircraft(p.aircraft_id)) then raise exception 'Page not editable' using errcode='42501'; end if;
  perform id from log_entry where page_id = p_page order by id for update;
  if exists(select 1 from log_entry where page_id = p_page and updated_at > p_started_at) then
    raise exception 'Entries changed while this page was being read; retry reading' using errcode='PT409';
  end if;
  if exists(select 1 from jsonb_array_elements(p.identity_suggestions) x where (x->>'reviewedAt')::timestamptz>p_started_at) then
    raise exception 'Page details changed while reading; retry' using errcode='PT409';
  end if;
  delete from log_entry where page_id=p_page and not owner_confirmed;
  for item in select value from jsonb_array_elements(p_entries) loop
    insert into log_entry(id,page_id,logbook_id,aircraft_id,entry_index,continues_next,is_continuation,
      entry_date,hobbs,tach,description,work_performed,parts,signature_name,mechanic_cert_number,
      ad_refs,sb_refs,confidence,field_confidence,field_boxes,extraction_schema_version,extraction_model,ai_prompt_version,owner_confirmed)
    select gen_random_uuid(),p.id,p.logbook_id,p.aircraft_id,r.entry_index,r.continues_next,r.is_continuation,
      r.entry_date,r.hobbs,r.tach,r.description,r.work_performed,r.parts,r.signature_name,r.mechanic_cert_number,
      r.ad_refs,r.sb_refs,r.confidence,r.field_confidence,r.field_boxes,r.extraction_schema_version,r.extraction_model,r.ai_prompt_version,false
    from jsonb_populate_record(null::log_entry,item) r;
  end loop;
  insert into signed_entry_scan(page_id,entry_id,aircraft_id)
    select p.id,e.id,p.aircraft_id from log_entry e where e.id=any(p_stickers) and e.aircraft_id=p.aircraft_id and e.authored_signed_at is not null
    on conflict(page_id,entry_id) do nothing;
  update page set content_kinds=case when p.content_reviewed_at is not null then p.content_kinds when p_state ? 'content_kinds' then array(select jsonb_array_elements_text(p_state->'content_kinds')) else p.content_kinds end,
    identity_suggestions=case when p_state ? 'identity_suggestions' then (
      select coalesce(jsonb_agg(value),'[]') from (
        select value from jsonb_array_elements(p.identity_suggestions) where value->>'status'<>'pending'
        union all
        select value from jsonb_array_elements(p_state->'identity_suggestions') n(value) where not exists(
          select 1 from jsonb_array_elements(p.identity_suggestions) o where o->>'id'=n.value->>'id' and o->>'status'<>'pending')
      ) kept) else p.identity_suggestions end,
    review_status=case when exists(select 1 from jsonb_array_elements(coalesce(p_state->'identity_suggestions','[]')) n where not exists(
      select 1 from jsonb_array_elements(p.identity_suggestions) o where o->>'id'=n->>'id' and o->>'status'<>'pending')) then 'unreviewed' else p.review_status end,
    ocr_text=p_state->>'ocr_text', extraction_confidence=(p_state->>'extraction_confidence')::numeric,
    detected_page_count=(p_state->>'detected_page_count')::int, unread_rotated_content=coalesce((p_state->>'unread_rotated_content')::boolean,false),
    extraction_status='extracted', extraction_error=null, extracted_at=clock_timestamp() where id=p.id;
end $$;


-- The inbox analysis records its provenance with the proposal. Replaced, not
-- overloaded: two candidates for a five-argument call would be ambiguous.
drop function if exists complete_inbox_analysis(uuid,uuid,timestamptz,text,jsonb,text);
create function complete_inbox_analysis(p_aircraft uuid,p_id uuid,p_base timestamptz,p_kind text,p_proposal jsonb,p_error text default null,
  p_ai_model text default null,p_ai_prompt_version text default null) returns jsonb language plpgsql security definer set search_path=public as $$
declare item aircraft_inbox;
begin
 select * into item from aircraft_inbox where id=p_id and aircraft_id=p_aircraft and can_edit_aircraft(p_aircraft) and (created_by=auth.uid() or exists(select 1 from aircraft where id=p_aircraft and owner_id=auth.uid())) for update;
 if item.id is null then raise exception 'Inbox item not found' using errcode='42501'; end if;
 if item.state='approved' or item.updated_at<>p_base then raise exception 'Upload changed during analysis' using errcode='40001'; end if;
 update aircraft_inbox set kind=p_kind,proposal=p_proposal,state=case when p_error is null then 'review' else 'failed' end,error=p_error,processing_until=null,
   ai_model=left(p_ai_model,120),ai_prompt_version=left(p_ai_prompt_version,40) where id=p_id returning * into item;
 return to_jsonb(item);
end $$;
revoke all on function complete_inbox_analysis(uuid,uuid,timestamptz,text,jsonb,text,text,text) from public,anon;
grant execute on function complete_inbox_analysis(uuid,uuid,timestamptz,text,jsonb,text,text,text) to authenticated, service_role;
