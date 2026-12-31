-- Recovery must include a worker killed after its last page, without retrying
-- every incomplete upload or parked batch on every reader tick. Existing
-- scan_batch_pending_notice_idx and page_batch_idx support this bounded lookup.
create function public.ready_reading_batch_notices(p_after uuid default null)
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

-- A push retry may repair a missing inbox message but must not rewrite the
-- completed timestamp or emit another scan_batch change-feed update.
create or replace function complete_reading_batch(p_batch_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare b scan_batch%rowtype; n_pages int; n_read int; n_pending int; n_entries int; n_look int; was_complete boolean;
begin
  perform pg_advisory_xact_lock(129737019,1);
  select * into b from scan_batch where id = p_batch_id for update;
  if not found then return false; end if;
  if b.notified_at is not null then return false; end if;
  select count(*), count(*) filter (where extraction_status = 'extracted'),
    count(*) filter (where extraction_status not in ('extracted','failed')), count(*) filter (where needs_look)
    into n_pages, n_read, n_pending, n_look from page where batch_id = b.id;
  if n_pages < b.expected_pages or n_pending > 0 then return false; end if;
  was_complete := b.completed_at is not null;
  update scan_batch set completed_at = now() where id = b.id and completed_at is null;
  if b.created_by is not null and not exists (
    select 1 from notification where user_id = b.created_by and kind = 'reading_done' and payload->>'batchId' = b.id::text
  ) then
    select count(*) into n_entries from log_entry e join page p on p.id = e.page_id
      where p.batch_id = b.id and p.extraction_status = 'extracted' and not e.owner_confirmed;
    insert into notification (user_id, aircraft_id, kind, title, body, deep_link, actions, payload, event_key)
      values (b.created_by, b.aircraft_id, 'reading_done', n_read || case when n_read = 1 then ' page read' else ' pages read' end,
        n_entries || case when n_entries = 1 then ' entry is' else ' entries are' end || ' ready to review. They don''t count until you confirm them.',
        'mytaillog://aircraft/' || b.aircraft_id || '/logbooks/review?batch=' || b.id,
        '[{"id":"review","label":"Review"}]'::jsonb, jsonb_build_object('batchId', b.id, 'needsLook', n_look), 'reading_done:' || b.id);
  end if;
  return not was_complete;
end $$;
