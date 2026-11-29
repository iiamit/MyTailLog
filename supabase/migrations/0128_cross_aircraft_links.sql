-- ===========================================================================
-- 0128 — Cross-aircraft integrity for references between aircraft-scoped rows.
--
-- RLS checks the row's own aircraft_id, not the aircraft of the rows it points
-- at, so an editor (or anyone who creates an aircraft of their own) could attach
-- a row to another tenant's logbook, page, squawk, visit or provider id. 0118
-- guarded its own tables; this does the same for every other foreign key
-- between two aircraft-scoped tables: the 0070-0081 tables (completions,
-- visits, providers, gaps, squawk photos, mechanic links, scan batches, time
-- checks) and the tables write_record() can patch.
--
-- guard_aircraft_links(col, table, col, table, ...) runs before insert or update
-- and refuses (23503) a reference whose target row is not on NEW.aircraft_id. A
-- table name ending in [] marks a uuid[] column (mechanic_link.squawk_ids).
-- Each trigger is `update of aircraft_id, <its reference columns>`, so updates
-- that touch none of them (OCR text, extraction, status) never run the guard.
-- When one is in the SET list but unchanged it is not re-checked, so historic
-- rows never block unrelated edits and ON DELETE SET NULL costs one compare.
-- SECURITY DEFINER so the lookup sees the target whatever the caller's RLS; it
-- only compares aircraft ids and returns nothing to the caller.
--
-- Not covered: backup_run.schedule_id (an all-aircraft schedule has a null
-- aircraft_id and runs per aircraft), and tables that already have their own
-- guard: aircraft_expense and engine_observation (0118), signed_entry_scan
-- (check_signed_entry_scan, which also requires the same logbook).
--
-- Lock profile: CREATE TRIGGER takes SHARE ROW EXCLUSIVE on each table for a
-- catalog-only change (no scan, no rewrite), so the migration is quick on a
-- live database. lock_timeout makes a deploy that queues behind a long
-- transaction fail fast (and be retried) instead of stalling writes meanwhile.
-- ===========================================================================

set local lock_timeout = '5s';

create or replace function public.guard_aircraft_links() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  fresh jsonb := to_jsonb(new);
  prior jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  target uuid := (fresh->>'aircraft_id')::uuid;
  moved boolean := tg_op = 'INSERT' or (prior->'aircraft_id') is distinct from (fresh->'aircraft_id');
  col text; ref text; ids uuid[]; found bigint; i int := 0;
begin
  while i < tg_nargs loop
    col := tg_argv[i]; ref := tg_argv[i + 1]; i := i + 2;
    if fresh->col is null or jsonb_typeof(fresh->col) = 'null' then continue; end if;
    if not moved and (prior->col) is not distinct from (fresh->col) then continue; end if;
    if right(ref, 2) = '[]' then
      ref := left(ref, -2);
      select coalesce(array_agg(distinct v::uuid), '{}') into ids from jsonb_array_elements_text(fresh->col) v;
    else
      ids := array[(fresh->>col)::uuid];
    end if;
    if cardinality(ids) = 0 then continue; end if;
    execute format('select count(*) from public.%I where id = any($1) and aircraft_id is not distinct from $2', ref)
      into found using ids, target;
    if found <> cardinality(ids) then
      raise exception '%.% must reference a % on the same aircraft', tg_table_name, col, ref
        using errcode = '23503';
    end if;
  end loop;
  return new;
end $$;
revoke all on function public.guard_aircraft_links() from public, anon, authenticated;

create trigger guard_aircraft_links before insert or update of aircraft_id, maintenance_item_id, ad_compliance_id, log_entry_id, visit_id on item_completion
  for each row execute function guard_aircraft_links(
  'maintenance_item_id', 'maintenance_item', 'ad_compliance_id', 'ad_compliance', 'log_entry_id', 'log_entry', 'visit_id', 'planned_visit');
create trigger guard_aircraft_links before insert or update of aircraft_id, provider_id on planned_visit
  for each row execute function guard_aircraft_links(
  'provider_id', 'service_provider');
create trigger guard_aircraft_links before insert or update of aircraft_id, visit_id, done_completion_id on planned_visit_item
  for each row execute function guard_aircraft_links(
  'visit_id', 'planned_visit', 'done_completion_id', 'item_completion');
create trigger guard_aircraft_links before insert or update of aircraft_id, provider_id on maintenance_item
  for each row execute function guard_aircraft_links(
  'provider_id', 'service_provider');
create trigger guard_aircraft_links before insert or update of aircraft_id, provider_id, component_id, reference_entry_id, verified_report_page_id on ad_compliance
  for each row execute function guard_aircraft_links(
  'provider_id', 'service_provider', 'component_id', 'component', 'reference_entry_id', 'log_entry', 'verified_report_page_id', 'page');
create trigger guard_aircraft_links before insert or update of aircraft_id, logbook_id on logbook_gap
  for each row execute function guard_aircraft_links(
  'logbook_id', 'logbook');
create trigger guard_aircraft_links before insert or update of aircraft_id, squawk_id on squawk_photo
  for each row execute function guard_aircraft_links(
  'squawk_id', 'squawk');
create trigger guard_aircraft_links before insert or update of aircraft_id, visit_id, provider_id, squawk_ids on mechanic_link
  for each row execute function guard_aircraft_links(
  'visit_id', 'planned_visit', 'provider_id', 'service_provider', 'squawk_ids', 'squawk[]');
create trigger guard_aircraft_links before insert or update of aircraft_id, logbook_id on scan_batch
  for each row execute function guard_aircraft_links(
  'logbook_id', 'logbook');
create trigger guard_aircraft_links before insert or update of aircraft_id, log_entry_id on time_check_dismissal
  for each row execute function guard_aircraft_links(
  'log_entry_id', 'log_entry');
create trigger guard_aircraft_links before insert or update of aircraft_id, visit_id on reminder_log
  for each row execute function guard_aircraft_links(
  'visit_id', 'planned_visit');
-- Tables write_record() patches, and their siblings.
create trigger guard_aircraft_links before insert or update of aircraft_id, logbook_id, batch_id, duplicate_of_page_id on page
  for each row execute function guard_aircraft_links(
  'logbook_id', 'logbook', 'batch_id', 'scan_batch', 'duplicate_of_page_id', 'page');
create trigger guard_aircraft_links before insert or update of aircraft_id, logbook_id, page_id, replaced_by_entry_id, supersedes_entry_id, authored_superseded_by on log_entry
  for each row execute function guard_aircraft_links(
  'logbook_id', 'logbook', 'page_id', 'page', 'replaced_by_entry_id', 'log_entry',
  'supersedes_entry_id', 'log_entry', 'authored_superseded_by', 'log_entry');
create trigger guard_aircraft_links before insert or update of aircraft_id, log_entry_id on document
  for each row execute function guard_aircraft_links(
  'log_entry_id', 'log_entry');
create trigger guard_aircraft_links before insert or update of aircraft_id, install_entry_id, removal_entry_id on component
  for each row execute function guard_aircraft_links(
  'install_entry_id', 'log_entry', 'removal_entry_id', 'log_entry');
create trigger guard_aircraft_links before insert or update of aircraft_id, resolved_log_entry_id on squawk
  for each row execute function guard_aircraft_links(
  'resolved_log_entry_id', 'log_entry');
create trigger guard_aircraft_links before insert or update of aircraft_id, component_id on oil_addition
  for each row execute function guard_aircraft_links(
  'component_id', 'component');
create trigger guard_aircraft_links before insert or update of aircraft_id, component_id, source_page_id, source_inbox_id on oil_analysis_sample
  for each row execute function guard_aircraft_links(
  'component_id', 'component', 'source_page_id', 'page', 'source_inbox_id', 'aircraft_inbox');
create trigger guard_aircraft_links before insert or update of aircraft_id, source_page_id on weight_balance
  for each row execute function guard_aircraft_links(
  'source_page_id', 'page');
create trigger guard_aircraft_links before insert or update of aircraft_id, page_id on scanned_document
  for each row execute function guard_aircraft_links(
  'page_id', 'page');
create trigger guard_aircraft_links before insert or update of aircraft_id, page_id on equipment_proposal
  for each row execute function guard_aircraft_links(
  'page_id', 'page');
create trigger guard_aircraft_links before insert or update of aircraft_id, document_id on aircraft_inbox
  for each row execute function guard_aircraft_links(
  'document_id', 'document');

-- The guard skips a column it can't find in the row, so a misspelt argument
-- would silently check nothing, and a column missing from `update of` would
-- never be checked on update. Refuse both here: every argument pair must name
-- a column of the table that the trigger fires on, and an aircraft-scoped
-- target table; aircraft_id must be in the column list too.
do $$
declare t record; args text[]; i int; ref text; num int2;
begin
  for t in select tgrelid::regclass as tbl, tgrelid, encode(tgargs, 'escape') as raw, tgattr::int2[] as cols
             from pg_trigger where tgname = 'guard_aircraft_links' and not tgisinternal loop
    select attnum into num from pg_attribute where attrelid = t.tgrelid and attname = 'aircraft_id' and not attisdropped;
    if num is null or not num = any(t.cols) then raise exception '% guard: does not fire on update of aircraft_id', t.tbl; end if;
    -- Each argument ends in a NUL byte, so the split ends with one empty element.
    args := string_to_array(t.raw, '\000');
    args := args[1 : cardinality(args) - 1];
    if cardinality(args) % 2 <> 0 then raise exception '% guard: odd argument list', t.tbl; end if;
    for i in 1 .. cardinality(args) by 2 loop
      ref := regexp_replace(args[i + 1], '\[\]$', '');
      num := null;
      select attnum into num from pg_attribute where attrelid = t.tgrelid and attname = args[i] and not attisdropped;
      if num is null then raise exception '% guard: no column %', t.tbl, args[i]; end if;
      if not num = any(t.cols) then raise exception '% guard: does not fire on update of %', t.tbl, args[i]; end if;
      if not exists (select 1 from pg_attribute where attrelid = to_regclass('public.' || quote_ident(ref))
                      and attname = 'aircraft_id' and not attisdropped) then
        raise exception '% guard: % is not an aircraft-scoped table', t.tbl, ref;
      end if;
    end loop;
  end loop;
end $$;

-- True when the column is a reference a guard checks. write_record() (0129) only
-- patches a reference column that this says is guarded.
create or replace function public.aircraft_link_guarded(p_table text, p_column text)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from pg_trigger t
    where t.tgrelid = to_regclass('public.' || quote_ident(p_table))
      and t.tgname = 'guard_aircraft_links' and not t.tgisinternal
      and p_column in (
        select arg from unnest(string_to_array(encode(t.tgargs, 'escape'), '\000')) with ordinality as a(arg, n)
         where n % 2 = 1));
$$;
revoke all on function public.aircraft_link_guarded(text, text) from public, anon;
grant execute on function public.aircraft_link_guarded(text, text) to authenticated, service_role;
