-- Apply before the reader rollout. Originals, extracted entries and inbox messages are retained.
-- DOWN: after rolling back application code, run supabase/rollback/0239_reader_deadlines_and_recovery.sql.
-- The rollback retains originals, entries and inbox messages; pause the reader while reverting.
set local lock_timeout = '5s';
alter table public.scan_batch add column notice_retry_at timestamptz;
alter table public.scan_batch add column notice_attempts integer not null default 0 check (notice_attempts >= 0);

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
    and (b.notice_retry_at is null or b.notice_retry_at <= now())
    and (p_after is null or b.id > p_after)
    and pages.uploaded >= b.expected_pages and pages.pending = 0
  order by b.id
  limit 100;
$$;

-- Claim the delivery attempt before HTTP. A killed worker or failed push waits
-- 5, 10, 20, 40, then 60 minutes rather than retrying every reader tick forever.
-- The existing per-batch background lease still excludes concurrent senders.
create function public.begin_reading_batch_notice(p_batch_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare b scan_batch%rowtype;
begin
  -- Same lock order as complete_reading_batch; never invert row/advisory locks.
  perform pg_advisory_xact_lock(129737019,1);
  select * into b from scan_batch where id = p_batch_id for update;
  if not found or b.notified_at is not null or b.notice_retry_at > now() then return false; end if;
  if (select count(*) from page where batch_id=b.id) < b.expected_pages
     or exists(select 1 from page where batch_id=b.id and extraction_status not in ('extracted','failed')) then return false; end if;
  perform public.complete_reading_batch(p_batch_id);
  if not exists(select 1 from scan_batch where id = p_batch_id and completed_at is not null) then return false; end if;
  update scan_batch set notice_attempts = notice_attempts + 1,
    notice_retry_at = now() + make_interval(secs => least(3600, 300 * power(2, least(notice_attempts, 4)))::integer)
    where id = p_batch_id;
  return true;
end $$;
revoke all on function public.begin_reading_batch_notice(uuid) from public, anon, authenticated;
grant execute on function public.begin_reading_batch_notice(uuid) to service_role;

-- Old deployed workers keep the original unfenced claim until the new code
-- opts in. The new reader gets a fresh generation for every claimed page.
alter table public.page add column read_lease_token uuid;
create function public.clear_page_reader_lease() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.extraction_status in ('queued','pending','waiting_allowance') then new.read_lease_token := null; end if;
  return new;
end $$;
create trigger clear_page_reader_lease before update of extraction_status on public.page
for each row execute function public.clear_page_reader_lease();

drop function public.claim_reading_pages(integer);
create function public.claim_reading_pages(p_limit integer, p_fenced boolean default false)
returns setof public.page
language sql security definer set search_path = public as $$
  update page p set extraction_status = 'processing', read_attempts = p.read_attempts + 1,
    read_after = null, extraction_error = null,
    read_lease_token = case when p_fenced then gen_random_uuid() else null end
  where p.id in (
    select q.id from page q
    where (q.extraction_status = 'queued' and q.duplicate_of_page_id is null)
      or (q.extraction_status = 'waiting_allowance' and coalesce(q.read_after, now()) <= now())
      or (q.extraction_status = 'processing' and q.read_attempts > 0 and q.updated_at < now() - interval '15 minutes')
    order by q.created_at limit greatest(1, least(p_limit, 50)) for update skip locked)
  returning p.*;
$$;
revoke all on function public.claim_reading_pages(integer,boolean) from public,anon,authenticated;
grant execute on function public.claim_reading_pages(integer,boolean) to service_role;

-- One small indexed lookup per queue; oldest eligible work gets first turn.
create function public.reader_queue_priority() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select kind from (
    (select 'pages' as kind, created_at from page where
      (extraction_status='queued' and duplicate_of_page_id is null)
      or (extraction_status='waiting_allowance' and coalesce(read_after,now())<=now())
      or (extraction_status='processing' and read_attempts>0 and updated_at<now()-interval '15 minutes')
      order by created_at limit 1)
    union all
    (select 'documents' as kind, created_at from document_analysis where next_try_at<=now()
      and ((state='queued' and attempts<3) or (state='processing' and processing_until<now()))
      order by created_at limit 1)
  ) due order by created_at,kind limit 1),'documents');
$$;
revoke all on function public.reader_queue_priority() from public,anon,authenticated;
grant execute on function public.reader_queue_priority() to service_role;

create or replace function public.replace_page_extraction(p_page uuid, p_started_at timestamp with time zone, p_entries jsonb, p_state jsonb, p_stickers uuid[] DEFAULT '{}'::uuid[]) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
declare p public.page; item jsonb; pending_document boolean := false;
begin
  perform pg_advisory_xact_lock(129737019,1);
  select * into p from page where id = p_page for update;
  if p.id is null or (current_user<>'service_role' and not can_edit_aircraft(p.aircraft_id)) then raise exception 'Page not editable' using errcode='42501'; end if;
  if p.read_lease_token::text is distinct from p_state->>'reader_lease_token' then
    raise exception 'Page reading changed; discard the old result' using errcode='PT409';
  end if;
  perform id from log_entry where page_id = p_page order by id for update;
  if exists(select 1 from log_entry where page_id = p_page and updated_at > p_started_at) then
    raise exception 'Entries changed while this page was being read; retry reading' using errcode='PT409';
  end if;
  if exists(select 1 from jsonb_array_elements(p.identity_suggestions) x where (x->>'reviewedAt')::timestamptz>p_started_at) then
    raise exception 'Page details changed while reading; retry' using errcode='PT409';
  end if;
  -- Pending document proposals and page state share the same generation fence.
  if p_state ? 'scanned_document' then
    insert into scanned_document(aircraft_id,page_id,doc_type,document_date,extracted,summary,applied,confidence,ai_model,ai_prompt_version)
    select p.aircraft_id,p.id,r.doc_type,r.document_date,r.extracted,r.summary,false,r.confidence,r.ai_model,r.ai_prompt_version
    from jsonb_populate_record(null::scanned_document,p_state->'scanned_document') r
    on conflict(page_id) do update set doc_type=excluded.doc_type,document_date=excluded.document_date,
      extracted=excluded.extracted,summary=excluded.summary,applied=false,confidence=excluded.confidence,
      ai_model=excluded.ai_model,ai_prompt_version=excluded.ai_prompt_version
    where not scanned_document.applied
    -- A skipped applied proposal returns no row; preserve its reviewed status.
    returning true into pending_document;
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
    review_status=case when coalesce(pending_document,false) or exists(select 1 from jsonb_array_elements(coalesce(p_state->'identity_suggestions','[]')) n where not exists(
      select 1 from jsonb_array_elements(p.identity_suggestions) o where o->>'id'=n->>'id' and o->>'status'<>'pending')) then 'unreviewed' else p.review_status end,
    ocr_text=p_state->>'ocr_text', extraction_confidence=(p_state->>'extraction_confidence')::numeric,
    detected_page_count=(p_state->>'detected_page_count')::int, unread_rotated_content=coalesce((p_state->>'unread_rotated_content')::boolean,false),
    needs_look=case when p_state ? 'needs_look' then (p_state->>'needs_look')::boolean else needs_look end,
    extraction_status='extracted', extraction_error=null, extracted_at=clock_timestamp() where id=p.id;
end $$;
