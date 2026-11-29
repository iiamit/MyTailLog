-- ===========================================================================
-- 0131 — Retention (09 §5.4, §6): change_log prune, push receipt expiry, view logs.
--
-- prune_retention(), called by the daily job (app/api/cron/daily), service role only:
--  * change_log: deletes entries older than change_log_keep_days (400) that a
--    LATER entry for the same row supersedes. Each row's latest entry stays,
--    tombstones included: a pull collapses to the latest state per row, the
--    pull of a newly accessible aircraft from cursor 0 needs every live row's
--    entry, and 09 §5.1 keeps D rows. The highest deleted seq is recorded in
--    sync_retention.min_seq_retained, so a phone whose cursor predates it gets
--    410 resync_required and rebuilds (cursor 0 is always served).
--    Off until sync_retention.change_log_prune_enabled is set; at most p_batch
--    entries per run.
--  * sync_mutation: deletes `ok` receipts not touched for 90 days. Conflicts
--    and errors stay. Off until sync_retention.receipt_expiry_enabled is set.
--  * record_room_view, mechanic_link_view: deletes views older than 2 years.
--    Always on, as the weekly trim it replaces was.
--
-- The flags live on sync_retention, not app_setting: app_setting.value is
-- checked to provider names (0055). 09 §5.4 is updated to say so.
--
-- change_log (row_id, seq) answers "is there a later entry for this row" with
-- one index probe. On a project with real data it MUST be pre-built
-- CONCURRENTLY first (docs/deploy-prerequisites.md, "Migrations 0130 and
-- 0131"); a plain build here would hold SHARE on change_log, and so block
-- every synced write, until this file commits.
--
-- Deploy order: apply this before the web build that calls prune_retention()
-- from the daily job. lib/retention.ts falls back to the old two-year view
-- trim while the function is missing, so an early web deploy only delays the
-- feed and receipt pruning.
-- ===========================================================================

set local lock_timeout = '5s';

alter table sync_retention
  add column change_log_prune_enabled boolean not null default false,
  add column change_log_keep_days integer not null default 400 check (change_log_keep_days >= 30),
  add column receipt_expiry_enabled boolean not null default false,
  add column last_pruned_at timestamptz;

create index if not exists change_log_row_seq_idx on change_log (row_id, seq);
create index if not exists sync_mutation_ok_age_idx on sync_mutation (updated_at) where status = 'ok';

create or replace function public.prune_retention(p_now timestamptz default now(), p_batch integer default 50000)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  settings sync_retention;
  boundary bigint;
  highest bigint;
  feed bigint := 0;
  receipts bigint := 0;
  room_views bigint := 0;
  link_views bigint := 0;
begin
  select * into settings from sync_retention for update;
  if settings.change_log_prune_enabled then
    -- seq follows commit order (0106), so everything below the first entry inside the window is older than it.
    select seq into boundary from change_log
     where changed_at >= p_now - make_interval(days => settings.change_log_keep_days) order by seq limit 1;
    boundary := coalesce(boundary, (select max(seq) + 1 from change_log), 0);
    with doomed as (
      select c.seq from change_log c
       where c.seq < boundary
         and exists (select 1 from change_log n where n.row_id = c.row_id and n.table_name = c.table_name and n.seq > c.seq)
       order by c.seq limit greatest(p_batch, 1)
    ), gone as (
      delete from change_log c using doomed d where c.seq = d.seq returning c.seq
    )
    select count(*), max(seq) into feed, highest from gone;
    if highest is not null then
      update sync_retention set min_seq_retained = greatest(min_seq_retained, highest), updated_at = now();
    end if;
  end if;
  if settings.receipt_expiry_enabled then
    delete from sync_mutation where status = 'ok' and updated_at < p_now - interval '90 days';
    get diagnostics receipts = row_count;
  end if;
  delete from record_room_view where created_at < p_now - interval '730 days';
  get diagnostics room_views = row_count;
  delete from mechanic_link_view where created_at < p_now - interval '730 days';
  get diagnostics link_views = row_count;
  update sync_retention set last_pruned_at = now();
  return jsonb_build_object('changeLog', feed, 'receipts', receipts, 'views', room_views + link_views,
    'minSeqRetained', (select min_seq_retained from sync_retention));
end $$;
revoke all on function public.prune_retention(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.prune_retention(timestamptz, integer) to service_role;
