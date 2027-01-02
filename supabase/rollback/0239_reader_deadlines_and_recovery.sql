-- Manual rollback only. First roll application code back and pause the reader.
-- Existing files, extracted records and inbox messages remain unchanged.
begin;
set local lock_timeout = '5s';
drop function public.begin_reading_batch_notice(uuid);
drop function public.reader_queue_priority();
drop function public.claim_reading_pages(integer,boolean);
create or replace function claim_reading_pages(p_limit integer)
returns setof page
language sql
security definer
set search_path = public
as $$
  update page p
     set extraction_status = 'processing',
         read_attempts = p.read_attempts + 1,
         read_after = null,
         extraction_error = null
   where p.id in (
     select q.id from page q
      where (q.extraction_status = 'queued' and q.duplicate_of_page_id is null)
         or (q.extraction_status = 'waiting_allowance' and coalesce(q.read_after, now()) <= now())
         or (q.extraction_status = 'processing' and q.read_attempts > 0 and q.updated_at < now() - interval '15 minutes')
      order by q.created_at
      limit greatest(1, least(p_limit, 50))
      for update skip locked)
  returning p.*;
$$;
revoke all on function claim_reading_pages(integer) from public, anon, authenticated;
grant execute on function claim_reading_pages(integer) to service_role;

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
-- Recovery must include a worker killed after its last page, without retrying
-- every incomplete upload or parked batch on every reader tick. Existing
-- scan_batch_pending_notice_idx and page_batch_idx support this bounded lookup.
create or replace function public.ready_reading_batch_notices(p_after uuid default null)
returns table (id uuid)
language sql stable set search_path = public as $$
  select b.id
  from public.scan_batch b
  cross join lateral (
    select count(*) as uploaded,
      count(*) filter (where p.extraction_status not in ('extracted', 'failed')) as pending
    from public.page p where p.batch_id = b.id
  ) pages
  where b.notified_at is null
    and (p_after is null or b.id > p_after)
    and pages.uploaded >= b.expected_pages and pages.pending = 0
  order by b.id
  limit 100;
$$;
revoke all on function public.ready_reading_batch_notices(uuid) from public, anon, authenticated;
grant execute on function public.ready_reading_batch_notices(uuid) to service_role;


drop trigger clear_page_reader_lease on public.page;
drop function public.clear_page_reader_lease();
alter table public.page drop column read_lease_token;
alter table public.scan_batch drop column notice_retry_at, drop column notice_attempts;
commit;
