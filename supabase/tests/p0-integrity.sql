-- Security and correctness regressions for migrations 0122-0127, run after every
-- migration has applied (test-owner-workspace.py and run-migrations.sh). Rolls
-- back; each block raises on failure.
begin;

-- 0122: ad_reference is shared AD text. Signed-in users read it and never write it.
insert into ad_reference (id, ad_number, title) values ('61220000-0000-0000-0000-000000000001', 'P0-2024-13-06', 'Official title');
do $$ begin
  assert not exists (select 1 from pg_policies where tablename = 'ad_reference' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')),
    'ad_reference still has a write policy';
  assert not has_table_privilege('authenticated', 'ad_reference', 'INSERT'), 'authenticated may insert ad_reference';
  assert not has_table_privilege('authenticated', 'ad_reference', 'UPDATE'), 'authenticated may update ad_reference';
  assert has_table_privilege('authenticated', 'ad_reference', 'SELECT'), 'authenticated lost ad_reference reads';
  assert not has_table_privilege('authenticated', 'ad_reference', 'DELETE'), 'authenticated may delete ad_reference';
  assert not has_table_privilege('authenticated', 'ad_reference', 'TRUNCATE'), 'authenticated may truncate ad_reference';
  assert not has_table_privilege('authenticated', 'ad_reference', 'REFERENCES'), 'authenticated keeps REFERENCES on ad_reference';
  assert not has_table_privilege('authenticated', 'ad_reference', 'TRIGGER'), 'authenticated keeps TRIGGER on ad_reference';
  assert not has_table_privilege('anon', 'ad_reference', 'INSERT'), 'anon may insert ad_reference';
  assert not has_table_privilege('anon', 'ad_reference', 'TRIGGER'), 'anon keeps TRIGGER on ad_reference';
end $$;
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-00000000000a","email":"owner@example.test"}';
do $$ begin
  insert into ad_reference (ad_number, title) values ('P0-forged', 'Forged');
  raise exception 'authenticated inserted ad_reference';
exception when insufficient_privilege then null; end $$;
do $$ begin
  update ad_reference set title = 'Forged' where id = '61220000-0000-0000-0000-000000000001';
  raise exception 'authenticated updated ad_reference';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into ad_reference (ad_number, title) values ('P0-2024-13-06', 'Forged')
    on conflict (ad_number) do update set title = excluded.title;
  raise exception 'authenticated upserted ad_reference';
exception when insufficient_privilege then null; end $$;
do $$ begin
  assert (select title from ad_reference where id = '61220000-0000-0000-0000-000000000001') = 'Official title', 'reads still work';
end $$;
reset role;
-- The server's service role still writes it.
set local role service_role;
update ad_reference set title = 'Verified title' where id = '61220000-0000-0000-0000-000000000001';
reset role;
do $$ begin
  assert (select title from ad_reference where id = '61220000-0000-0000-0000-000000000001') = 'Verified title', 'service role write';
end $$;

-- 0123: an API reading names its client, and its external_ref is namespaced by it.
do $$ begin
  insert into hours_reading (aircraft_id, reading_date, tach, source, external_ref)
  values ('10000000-0000-0000-0000-000000000001', '2026-07-10', 4100, 'api', '123456');
  raise exception 'api reading without a client accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into hours_reading (aircraft_id, reading_date, tach, source, oauth_client_id, external_ref)
  values ('10000000-0000-0000-0000-000000000001', '2026-07-10', 4100, 'api', 'client-a', 'client-b:123456');
  raise exception 'api reading under another client''s ref accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into hours_reading (aircraft_id, reading_date, tach, source, oauth_client_id, external_ref)
  values ('10000000-0000-0000-0000-000000000001', '2026-07-10', 4100, 'api', 'client-a', null);
  raise exception 'api reading without an external_ref accepted';
exception when check_violation then null; end $$;
do $$ begin
  assert (select convalidated from pg_constraint where conname = 'hours_reading_api_client_chk'),
    'hours_reading_api_client_chk was left NOT VALID';
end $$;
insert into hours_reading (aircraft_id, reading_date, tach, source, external_ref)
values ('10000000-0000-0000-0000-000000000001', '2026-07-10', 4100, 'myflightbook', '123456');
insert into hours_reading (aircraft_id, reading_date, tach, source, oauth_client_id, external_ref)
values ('10000000-0000-0000-0000-000000000001', '2026-07-10', 9999, 'api', 'client-a', 'client-a:123456');
do $$ begin
  assert (select tach from hours_reading where source = 'myflightbook' and external_ref = '123456'
          and aircraft_id = '10000000-0000-0000-0000-000000000001') = 4100, 'API row collided with the MyFlightBook row';
end $$;

-- 0124: recording compliance on Aug 31 for a 6-month recurring AD comes due at the end of February.
insert into aircraft (id, owner_id, tail_number) values ('11220000-0000-4000-a000-000000000001', '00000000-0000-0000-0000-00000000000a', 'N122QA');
insert into ad_compliance (id, aircraft_id, kind, reference, recurring, interval_months, status)
values ('61240000-0000-0000-0000-000000000001', '11220000-0000-4000-a000-000000000001', 'ad', 'P0-month-end', true, 6, 'open');
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-00000000000a","email":"owner@example.test"}';
do $$ declare stamp timestamptz; result jsonb; begin
  select updated_at into stamp from ad_compliance where id = '61240000-0000-0000-0000-000000000001';
  result = record_ad_compliance('11220000-0000-4000-a000-000000000001', '61240000-0000-0000-0000-000000000001', stamp, '2026-08-31', null, null, 'inspected');
  assert result->>'status' = 'ok', result::text;
  assert result->'row'->>'next_due_date' = '2027-02-28', 'Aug 31 + 6 months must be Feb 28, got ' || (result->'row'->>'next_due_date');
end $$;
reset role;

-- 0125: the data fix repaired the stored overflow value and left the others alone.
do $$ begin
  assert (select next_due_date from ad_compliance where id = '61250000-0000-0000-0000-000000000001') = '2027-02-28', 'overflowed next due not repaired';
  assert (select next_due_date from ad_compliance where id = '61250000-0000-0000-0000-000000000002') = '2027-01-15', 'hand-set next due changed';
  assert (select next_due_date from ad_compliance where id = '61250000-0000-0000-0000-000000000003') = '2027-02-15', 'mid-month next due changed';
end $$;

-- 0126: duplicate gaps were collapsed onto the explained row, and the key is unique.
do $$ begin
  assert (select count(*) from logbook_gap where logbook_id = '20000000-0000-0000-0000-000000000001'
          and from_date = '1998-01-01' and to_date = '2003-01-01' and source = 'coverage_rule') = 1, 'duplicate gap kept';
  assert exists (select 1 from logbook_gap where id = '61260000-0000-0000-0000-000000000002'), 'the owner-explained gap was not the one kept';
end $$;
do $$ begin
  insert into logbook_gap (aircraft_id, logbook_id, from_date, to_date, source)
  values ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '1998-01-01', '2003-01-01', 'coverage_rule');
  raise exception 'duplicate detected gap accepted';
exception when unique_violation then null; end $$;
-- An owner may declare a gap with the same span as a detected one.
insert into logbook_gap (aircraft_id, logbook_id, from_date, to_date, source)
values ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '1998-01-01', '2003-01-01', 'owner');

rollback;
