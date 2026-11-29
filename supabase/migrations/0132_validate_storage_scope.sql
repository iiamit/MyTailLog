-- ===========================================================================
-- 0132 — Validate the storage-path scope checks 0106 added NOT VALID.
--
-- 0106 bound page/document/squawk_photo/hours_reading storage paths to their
-- own aircraft for new writes and left historic rows for review. This checks
-- each table: when no existing row violates its constraint, VALIDATE runs
-- (SHARE UPDATE EXCLUSIVE: reads and writes continue during the scan). When
-- rows do violate it, the constraint stays NOT VALID and a WARNING names the
-- constraint and the count, so applying this never fails on live data. Find
-- those rows with the audit query in supabase/README.md ("Notes for
-- 0128-0134"), fix or remove them, then re-run this file.
-- ===========================================================================

set local lock_timeout = '5s';

do $$
declare t text; c text; con text; bad bigint;
begin
  for t, c in values ('page','storage_path'), ('page','thumbnail_path'),
    ('document','storage_path'), ('squawk_photo','storage_path'),
    ('squawk_photo','thumbnail_path'), ('hours_reading','photo_path')
  loop
    con := t || '_' || c || '_aircraft_scope';
    continue when not exists (select 1 from pg_constraint where conname = con and not convalidated);
    execute format('select count(*) from public.%I where %I is not null and not public.aircraft_storage_path(%I, aircraft_id)', t, c, c)
      into bad;
    if bad = 0 then
      execute format('alter table public.%I validate constraint %I', t, con);
    else
      raise warning '% left NOT VALID: % existing row(s) point outside their aircraft', con, bad;
    end if;
  end loop;
end $$;
