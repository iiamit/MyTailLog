-- Data hardening regressions for migrations 0128-0134, run after every migration
-- has applied (test-owner-workspace.py and run-migrations.sh). Self-contained
-- fixtures, rolled back; each block raises on failure.
begin;

-- Two tenants. A owns T1 (E and C edit it, V views it); B owns T2.
insert into auth.users (id, email) values
  ('71280000-0000-4000-a000-00000000000a', 'a128@example.test'),
  ('71280000-0000-4000-a000-00000000000b', 'b128@example.test'),
  ('71280000-0000-4000-a000-00000000000e', 'e128@example.test'),
  ('71280000-0000-4000-a000-00000000000c', 'c128@example.test'),
  ('71280000-0000-4000-a000-00000000000f', 'v128@example.test');
insert into aircraft (id, owner_id, tail_number) values
  ('71280000-0000-4000-a000-000000000001', '71280000-0000-4000-a000-00000000000a', 'N128A'),
  ('71280000-0000-4000-b000-000000000001', '71280000-0000-4000-a000-00000000000b', 'N128B');
insert into aircraft_share (aircraft_id, invited_email, role, invited_by) values
  ('71280000-0000-4000-a000-000000000001', 'e128@example.test', 'editor', '71280000-0000-4000-a000-00000000000a'),
  ('71280000-0000-4000-a000-000000000001', 'c128@example.test', 'editor', '71280000-0000-4000-a000-00000000000a'),
  ('71280000-0000-4000-a000-000000000001', 'v128@example.test', 'viewer', '71280000-0000-4000-a000-00000000000a');

-- id k of tenant x ('a' = T1, 'b' = T2).
create function pg_temp.fx(k text, x text) returns uuid language sql immutable as
  $$ select format('7128000%s-0000-4000-%s000-000000000001', k, x)::uuid $$;
create function pg_temp.ac(x text) returns uuid language sql immutable as
  $$ select format('71280000-0000-4000-%s000-000000000001', x)::uuid $$;
-- The statement must be refused by a 0128 guard (not by a plain missing-row FK).
create function pg_temp.refused(stmt text) returns void language plpgsql as $$
begin
  execute stmt;
  raise exception 'cross-aircraft reference accepted: %', stmt;
exception when foreign_key_violation then
  if sqlerrm not like '%on the same aircraft%' then raise; end if;
end $$;

do $$
declare x text; ac uuid;
begin
  foreach x in array array['a', 'b'] loop
    ac := pg_temp.ac(x);
    insert into logbook (id, aircraft_id, type) values (pg_temp.fx('1', x), ac, 'airframe');
    insert into page (id, aircraft_id, logbook_id, storage_path) values (pg_temp.fx('2', x), ac, pg_temp.fx('1', x), ac || '/pages/p.jpg');
    insert into log_entry (id, aircraft_id, logbook_id, page_id, description) values (pg_temp.fx('3', x), ac, pg_temp.fx('1', x), pg_temp.fx('2', x), 'Annual');
    insert into squawk (id, aircraft_id, description) values (pg_temp.fx('4', x), ac, 'Nav light');
    insert into service_provider (id, aircraft_id, name, kind) values (pg_temp.fx('5', x), ac, 'Shop', 'mechanic');
    insert into planned_visit (id, aircraft_id, week_of, provider_id) values (pg_temp.fx('6', x), ac, '2026-11-23', pg_temp.fx('5', x));
    insert into maintenance_item (id, aircraft_id, kind, label, provider_id) values (pg_temp.fx('7', x), ac, 'annual', 'Annual', pg_temp.fx('5', x));
    insert into ad_compliance (id, aircraft_id, reference) values (pg_temp.fx('8', x), ac, '2026-01-01');
    insert into component (id, aircraft_id, name, install_entry_id) values (pg_temp.fx('9', x), ac, 'Engine', pg_temp.fx('3', x));
    insert into document (id, aircraft_id, type, log_entry_id) values (pg_temp.fx('a', x), ac, 'other', pg_temp.fx('3', x));
    insert into scan_batch (id, aircraft_id, logbook_id, source, expected_pages) values (pg_temp.fx('b', x), ac, pg_temp.fx('1', x), 'web_upload', 1);
    insert into item_completion (id, aircraft_id, maintenance_item_id, log_entry_id, visit_id, done_date, source)
      values (pg_temp.fx('c', x), ac, pg_temp.fx('7', x), pg_temp.fx('3', x), pg_temp.fx('6', x), '2026-11-01', 'mark_done');
    insert into aircraft_inbox (id, aircraft_id, file_name, mime_type, size_bytes, storage_path, sha256, document_id)
      values (pg_temp.fx('d', x), ac, 'a.pdf', 'application/pdf', 1, ac || '/inbox/' || pg_temp.fx('d', x) || '/a.pdf', repeat('a', 64), pg_temp.fx('a', x));
  end loop;
end $$;

-- 0128: every guarded reference from a T1 row to a T2 row is refused (insert, and update of a T1 row).
do $$
declare a uuid := pg_temp.ac('a');
  b1 text := pg_temp.fx('1','b'); b2 text := pg_temp.fx('2','b'); b3 text := pg_temp.fx('3','b'); b4 text := pg_temp.fx('4','b');
  b5 text := pg_temp.fx('5','b'); b6 text := pg_temp.fx('6','b'); b7 text := pg_temp.fx('7','b'); b8 text := pg_temp.fx('8','b');
  b9 text := pg_temp.fx('9','b'); ba text := pg_temp.fx('a','b'); bb text := pg_temp.fx('b','b'); bc text := pg_temp.fx('c','b');
  bd text := pg_temp.fx('d','b'); a4 text := pg_temp.fx('4','a'); a6 text := pg_temp.fx('6','a');
begin
  perform pg_temp.refused(format('insert into item_completion (aircraft_id, maintenance_item_id, done_date, source) values (%L, %L, ''2026-01-01'', ''mark_done'')', a, b7));
  perform pg_temp.refused(format('insert into item_completion (aircraft_id, ad_compliance_id, done_date, source) values (%L, %L, ''2026-01-01'', ''mark_done'')', a, b8));
  perform pg_temp.refused(format('update item_completion set log_entry_id = %L where id = %L', b3, pg_temp.fx('c','a')));
  perform pg_temp.refused(format('update item_completion set visit_id = %L where id = %L', b6, pg_temp.fx('c','a')));
  perform pg_temp.refused(format('insert into planned_visit (aircraft_id, week_of, provider_id) values (%L, ''2026-11-23'', %L)', a, b5));
  perform pg_temp.refused(format('insert into planned_visit_item (aircraft_id, visit_id, item_key) values (%L, %L, %L)', a, b6, 'squawk:' || a4));
  perform pg_temp.refused(format('insert into planned_visit_item (aircraft_id, visit_id, item_key, done_completion_id) values (%L, %L, %L, %L)', a, a6, 'squawk:' || a4, bc));
  perform pg_temp.refused(format('update maintenance_item set provider_id = %L where id = %L', b5, pg_temp.fx('7','a')));
  perform pg_temp.refused(format('update ad_compliance set provider_id = %L where id = %L', b5, pg_temp.fx('8','a')));
  perform pg_temp.refused(format('update ad_compliance set component_id = %L where id = %L', b9, pg_temp.fx('8','a')));
  perform pg_temp.refused(format('update ad_compliance set reference_entry_id = %L where id = %L', b3, pg_temp.fx('8','a')));
  perform pg_temp.refused(format('update ad_compliance set verified_report_page_id = %L where id = %L', b2, pg_temp.fx('8','a')));
  perform pg_temp.refused(format('insert into logbook_gap (aircraft_id, logbook_id, from_date, to_date, source) values (%L, %L, ''2001-01-01'', ''2002-01-01'', ''owner'')', a, b1));
  perform pg_temp.refused(format('insert into squawk_photo (aircraft_id, squawk_id, storage_path) values (%L, %L, %L)', a, b4, a || '/squawks/x.jpg'));
  perform pg_temp.refused(format('insert into mechanic_link (aircraft_id, kind, squawk_ids, recipient_label, token_hash, token_enc, expires_at, created_by) values (%L, ''squawk'', array[%L, %L]::uuid[], ''M'', ''h1'', ''e'', now() + interval ''1 day'', ''71280000-0000-4000-a000-00000000000a'')', a, a4, b4));
  perform pg_temp.refused(format('insert into mechanic_link (aircraft_id, kind, visit_id, recipient_label, token_hash, token_enc, expires_at, created_by) values (%L, ''visit'', %L, ''M'', ''h2'', ''e'', now() + interval ''1 day'', ''71280000-0000-4000-a000-00000000000a'')', a, b6));
  perform pg_temp.refused(format('insert into mechanic_link (aircraft_id, kind, visit_id, provider_id, recipient_label, token_hash, token_enc, expires_at, created_by) values (%L, ''visit'', %L, %L, ''M'', ''h3'', ''e'', now() + interval ''1 day'', ''71280000-0000-4000-a000-00000000000a'')', a, a6, b5));
  perform pg_temp.refused(format('insert into scan_batch (aircraft_id, logbook_id, source, expected_pages) values (%L, %L, ''web_upload'', 1)', a, b1));
  perform pg_temp.refused(format('insert into time_check_dismissal (aircraft_id, component, log_entry_id, written_value, calculated_value, action) values (%L, ''engine'', %L, 1, 2, ''agree'')', a, b3));
  perform pg_temp.refused(format('insert into reminder_log (user_id, aircraft_id, item_key, due_signature, visit_id) values (''71280000-0000-4000-a000-00000000000a'', %L, ''visit:x'', ''s'', %L)', a, b6));
  perform pg_temp.refused(format('update page set logbook_id = %L where id = %L', b1, pg_temp.fx('2','a')));
  perform pg_temp.refused(format('update page set batch_id = %L where id = %L', bb, pg_temp.fx('2','a')));
  perform pg_temp.refused(format('update page set duplicate_of_page_id = %L where id = %L', b2, pg_temp.fx('2','a')));
  perform pg_temp.refused(format('update log_entry set logbook_id = %L where id = %L', b1, pg_temp.fx('3','a')));
  perform pg_temp.refused(format('update log_entry set page_id = %L where id = %L', b2, pg_temp.fx('3','a')));
  perform pg_temp.refused(format('update log_entry set replaced_by_entry_id = %L where id = %L', b3, pg_temp.fx('3','a')));
  perform pg_temp.refused(format('update log_entry set supersedes_entry_id = %L where id = %L', b3, pg_temp.fx('3','a')));
  perform pg_temp.refused(format('update log_entry set authored_superseded_by = %L where id = %L', b3, pg_temp.fx('3','a')));
  perform pg_temp.refused(format('insert into log_entry (aircraft_id, logbook_id, description, supersedes_entry_id) values (%L, %L, ''x'', %L)', a, pg_temp.fx('1','a'), b3));
  perform pg_temp.refused(format('update document set log_entry_id = %L where id = %L', b3, pg_temp.fx('a','a')));
  perform pg_temp.refused(format('update component set removal_entry_id = %L where id = %L', b3, pg_temp.fx('9','a')));
  perform pg_temp.refused(format('update component set install_entry_id = %L where id = %L', b3, pg_temp.fx('9','a')));
  perform pg_temp.refused(format('insert into component (aircraft_id, name, install_entry_id) values (%L, ''Prop'', %L)', a, b3));
  perform pg_temp.refused(format('update squawk set resolved_log_entry_id = %L where id = %L', b3, a4));
  perform pg_temp.refused(format('insert into oil_addition (aircraft_id, added_date, quarts, component_id) values (%L, ''2026-01-01'', 1, %L)', a, b9));
  perform pg_temp.refused(format('insert into oil_analysis_sample (aircraft_id, sample_date, source_page_id) values (%L, ''2026-01-01'', %L)', a, b2));
  perform pg_temp.refused(format('insert into oil_analysis_sample (aircraft_id, sample_date, component_id) values (%L, ''2026-01-01'', %L)', a, b9));
  perform pg_temp.refused(format('insert into oil_analysis_sample (aircraft_id, sample_date, source_inbox_id) values (%L, ''2026-01-01'', %L)', a, bd));
  perform pg_temp.refused(format('insert into weight_balance (aircraft_id, revision_date, source_page_id) values (%L, ''2026-01-01'', %L)', a, b2));
  perform pg_temp.refused(format('insert into scanned_document (aircraft_id, page_id, doc_type) values (%L, %L, ''other'')', a, b2));
  perform pg_temp.refused(format('insert into equipment_proposal (aircraft_id, name, page_id) values (%L, ''GPS'', %L)', a, b2));
  perform pg_temp.refused(format('update aircraft_inbox set document_id = %L where id = %L', ba, pg_temp.fx('d','a')));
end $$;
-- Each guard fires only on updates of aircraft_id or its reference columns, so OCR, extraction and
-- status updates of page, log_entry, document and component never run it.
do $$ declare t record; begin
  assert (select count(*) from pg_trigger where tgname = 'guard_aircraft_links' and not tgisinternal) = 22, 'guard trigger count';
  for t in select tgrelid::regclass as tbl, cardinality(tgattr::int2[]) as n, tgnargs from pg_trigger
            where tgname = 'guard_aircraft_links' and not tgisinternal loop
    assert t.n = t.tgnargs / 2 + 1, format('%s guard fires on %s columns, expected aircraft_id and %s references', t.tbl, t.n, t.tgnargs / 2);
  end loop;
end $$;
-- Same-aircraft references, and unrelated edits of a row whose reference is unchanged, still work.
update page set duplicate_of_page_id = null, ocr_text = 'ok' where id = pg_temp.fx('2','a');
update maintenance_item set label = 'Annual inspection' where id = pg_temp.fx('7','a');
insert into mechanic_link (aircraft_id, kind, squawk_ids, recipient_label, token_hash, token_enc, expires_at, created_by)
values (pg_temp.ac('a'), 'squawk', array[pg_temp.fx('4','a')], 'M. Torres', 'h-owner', 'e', now() + interval '30 days', '71280000-0000-4000-a000-00000000000a');

-- 0128 through RLS: an editor's direct write and write_record() are both refused.
set local role authenticated;
set local request.jwt.claims = '{"sub":"71280000-0000-4000-a000-00000000000e","email":"e128@example.test"}';
do $$ begin
  perform pg_temp.refused(format('insert into squawk_photo (aircraft_id, squawk_id, storage_path, created_by) values (%L, %L, %L, %L)',
    pg_temp.ac('a'), pg_temp.fx('4','b'), pg_temp.ac('a') || '/squawks/x.jpg', '71280000-0000-4000-a000-00000000000e'));
  perform pg_temp.refused(format('select write_record(''log_entry'', %L, %L, %L, %L, false)', pg_temp.ac('a'), pg_temp.fx('3','a'),
    (select updated_at from log_entry where id = pg_temp.fx('3','a')), jsonb_build_object('logbook_id', pg_temp.fx('1','b'))));
end $$;
reset role;

-- 0129: write_record() refuses a reference column no guard checks, and knows time_check_dismissal.
alter table squawk add column test_unguarded_book uuid references logbook(id);
insert into time_check_dismissal (id, aircraft_id, component, log_entry_id, written_value, calculated_value, action)
values ('71290000-0000-4000-a000-000000000001', pg_temp.ac('a'), 'engine', pg_temp.fx('3','a'), 1, 2, 'agree');
set local role authenticated;
set local request.jwt.claims = '{"sub":"71280000-0000-4000-a000-00000000000e","email":"e128@example.test"}';
do $$ begin
  perform write_record('squawk', pg_temp.ac('a'), pg_temp.fx('4','a'), (select updated_at from squawk where id = pg_temp.fx('4','a')),
    jsonb_build_object('test_unguarded_book', pg_temp.fx('1','a')), false);
  raise exception 'write_record patched an unguarded reference';
exception when insufficient_privilege then null; end $$;
do $$ declare r jsonb; begin
  r := write_record('squawk', pg_temp.ac('a'), pg_temp.fx('4','a'), (select updated_at from squawk where id = pg_temp.fx('4','a')),
    '{"description":"Nav light out"}', false);
  assert r->>'status' = 'ok', 'write_record plain patch: ' || r::text;
  r := write_record('time_check_dismissal', pg_temp.ac('a'), '71290000-0000-4000-a000-000000000001',
    (select updated_at from time_check_dismissal where id = '71290000-0000-4000-a000-000000000001'), '{"action":"added_to_annual_prep"}', false);
  assert r->>'status' = 'ok', 'write_record time_check_dismissal: ' || r::text;
end $$;
reset role;
alter table squawk drop column test_unguarded_book;

-- 0130: the account pull's owner index, and the reference indexes.
do $$ begin
  assert to_regclass('public.change_log_owner_seq_idx') is not null, 'change_log (owner_id, seq) index missing';
  assert to_regclass('public.change_log_owner_idx') is null, 'superseded change_log owner index kept';
  assert to_regclass('public.page_duplicate_of_idx') is not null, 'page.duplicate_of_page_id index missing';
  assert to_regclass('public.item_completion_visit_idx') is not null, 'item_completion.visit_id index missing';
  assert to_regclass('public.planned_visit_item_done_completion_idx') is not null, 'planned_visit_item.done_completion_id index missing';
  assert to_regclass('public.time_check_dismissal_entry_idx') is not null, 'time_check_dismissal.log_entry_id index missing';
end $$;

-- 0131: retention. Flags off: the feed and receipts are kept, old views go.
insert into change_log (table_name, row_id, op, aircraft_id) values
  ('squawk', '71310000-0000-4000-a000-000000000001', 'I', pg_temp.ac('a')),
  ('squawk', '71310000-0000-4000-a000-000000000001', 'U', pg_temp.ac('a')),
  ('squawk', '71310000-0000-4000-a000-000000000001', 'U', pg_temp.ac('a')),
  ('squawk', '71310000-0000-4000-a000-000000000002', 'I', pg_temp.ac('a')),
  ('squawk', '71310000-0000-4000-a000-000000000003', 'I', pg_temp.ac('a')),
  ('squawk', '71310000-0000-4000-a000-000000000003', 'D', pg_temp.ac('a'));
insert into sync_mutation (user_id, id, aircraft_id, type, status) values
  ('71280000-0000-4000-a000-00000000000a', 'r-ok', pg_temp.ac('a'), 'squawk.update', 'ok'),
  ('71280000-0000-4000-a000-00000000000a', 'r-conflict', pg_temp.ac('a'), 'squawk.update', 'conflict');
insert into mechanic_link_view (link_id) select id from mechanic_link where token_hash = 'h-owner';
do $$ declare r jsonb; begin
  r := prune_retention(now() + interval '800 days');
  assert (r->>'changeLog')::int = 0 and (r->>'receipts')::int = 0, 'pruned while disabled: ' || r::text;
  assert (r->>'views')::int >= 1, 'old views kept: ' || r::text;
  assert not exists (select 1 from mechanic_link_view v join mechanic_link l on l.id = v.link_id where l.token_hash = 'h-owner'), 'view kept';
  assert (select count(*) from change_log where row_id::text like '71310000-%') = 6, 'feed pruned while disabled';
  assert (select count(*) from sync_mutation where id like 'r-%') = 2, 'receipts expired while disabled';
end $$;
-- Recent rows stay even when enabled.
update sync_retention set change_log_prune_enabled = true, receipt_expiry_enabled = true;
do $$ declare r jsonb; begin
  r := prune_retention(now());
  assert (select count(*) from change_log where row_id::text like '71310000-%') = 6, 'recent feed pruned';
  assert (select count(*) from sync_mutation where id like 'r-%') = 2, 'recent receipt expired';
end $$;
-- Old: superseded entries go; each row's latest entry (tombstone included) and open conflicts stay.
do $$ declare r jsonb; top bigint; superseded bigint; begin
  select max(seq) into top from change_log where row_id = '71310000-0000-4000-a000-000000000001' and op = 'U';
  -- The newest superseded entry anywhere in the feed: row …003's insert, written last.
  select seq into superseded from change_log where row_id = '71310000-0000-4000-a000-000000000003' and op = 'I';
  r := prune_retention(now() + interval '800 days');
  assert (select string_agg(row_id::text || ':' || op, ',' order by seq) from change_log where row_id::text like '71310000-%')
       = '71310000-0000-4000-a000-000000000001:U,71310000-0000-4000-a000-000000000002:I,71310000-0000-4000-a000-000000000003:D',
    'latest entries: ' || (select string_agg(row_id::text || ':' || op, ',' order by seq) from change_log where row_id::text like '71310000-%');
  assert exists (select 1 from change_log where seq = top), 'latest update pruned';
  assert (select min_seq_retained from sync_retention) = superseded,
    'min_seq_retained is not the highest pruned seq: ' || (select min_seq_retained from sync_retention) || ' vs ' || superseded;
  assert (r->>'changeLog')::int >= 3, 'pruned count: ' || r::text;
  assert (select array_agg(id order by id) from sync_mutation where id like 'r-%') = array['r-conflict'], 'receipt expiry';
  assert (select last_pruned_at from sync_retention) is not null, 'last_pruned_at not stamped';
end $$;
set local role authenticated;
set local request.jwt.claims = '{"sub":"71280000-0000-4000-a000-00000000000a","email":"a128@example.test"}';
do $$ begin
  perform prune_retention();
  raise exception 'authenticated ran prune_retention';
exception when insufficient_privilege then null; end $$;
reset role;

-- 0132: 0106's storage scope checks are validated.
do $$ begin
  assert (select count(*) from pg_constraint where conname like '%\_aircraft\_scope' and not convalidated) = 0,
    'a storage scope check is still NOT VALID';
  assert (select count(*) from pg_constraint where conname like '%\_aircraft\_scope') = 6, 'storage scope checks missing';
end $$;

-- 0133: mechanic links. The editor can't un-revoke or take over a link; revoke is one way, by RPC.
set local role authenticated;
set local request.jwt.claims = '{"sub":"71280000-0000-4000-a000-00000000000e","email":"e128@example.test"}';
do $$ begin
  update mechanic_link set created_by = '71280000-0000-4000-a000-00000000000e' where token_hash = 'h-owner';
  raise exception 'editor took over a link';
exception when insufficient_privilege then null; end $$;
-- A future created_at would stretch the 91-day cap (expires_at <= created_at + 91 days) to years.
do $$ begin
  insert into mechanic_link (aircraft_id, kind, squawk_ids, recipient_label, token_hash, token_enc, expires_at, created_by, created_at)
  values (pg_temp.ac('a'), 'squawk', array[pg_temp.fx('4','a')], 'Forever', 'h-forever', 'e', now() + interval '5 years 30 days',
          '71280000-0000-4000-a000-00000000000e', now() + interval '5 years');
  raise exception 'editor created a link with a future created_at';
exception when insufficient_privilege then null; end $$;
do $$ declare r jsonb; link uuid := (select id from mechanic_link where token_hash = 'h-owner'); begin
  r := revoke_mechanic_link(pg_temp.ac('a'), link);
  assert r->>'revokedAt' is not null and not (r->>'alreadyRevoked')::boolean, 'editor revoke: ' || r::text;
  r := revoke_mechanic_link(pg_temp.ac('a'), link);
  assert (r->>'alreadyRevoked')::boolean, 'second revoke';
  assert revoke_mechanic_link(pg_temp.ac('a'), pg_temp.fx('6','a')) is null, 'unknown link';
end $$;
do $$ begin
  update mechanic_link set revoked_at = null where token_hash = 'h-owner';
  raise exception 'editor un-revoked a link';
exception when insufficient_privilege then null; end $$;
do $$ begin
  delete from mechanic_link where token_hash = 'h-owner';
  raise exception 'editor deleted a link';
exception when insufficient_privilege then null; end $$;
-- The editor's own link, which can only be shortened.
insert into mechanic_link (aircraft_id, kind, squawk_ids, recipient_label, token_hash, token_enc, expires_at, created_by)
values (pg_temp.ac('a'), 'squawk', array[pg_temp.fx('4','a')], 'Avionics', 'h-editor', 'e', now() + interval '10 days', '71280000-0000-4000-a000-00000000000e');
do $$ declare link uuid := (select id from mechanic_link where token_hash = 'h-editor'); r jsonb; begin
  r := shorten_mechanic_link(pg_temp.ac('a'), link, now() + interval '60 days');
  assert (r->>'expiresAt')::timestamptz <= now() + interval '10 days', 'expiry extended';
  r := shorten_mechanic_link(pg_temp.ac('a'), link, now() + interval '2 days');
  assert (r->>'expiresAt')::timestamptz <= now() + interval '2 days', 'expiry not shortened';
end $$;
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"71280000-0000-4000-a000-00000000000f","email":"v128@example.test"}';
do $$ begin
  perform revoke_mechanic_link(pg_temp.ac('a'), (select id from mechanic_link where token_hash = 'h-editor'));
  raise exception 'viewer revoked a link';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform shorten_mechanic_link(pg_temp.ac('a'), (select id from mechanic_link where token_hash = 'h-editor'), now() + interval '1 day');
  raise exception 'viewer shortened a link';
exception when insufficient_privilege then null; end $$;
reset role;
-- Editor C's link, for the share-removal case below.
set local role authenticated;
set local request.jwt.claims = '{"sub":"71280000-0000-4000-a000-00000000000c","email":"c128@example.test"}';
insert into mechanic_link (aircraft_id, kind, squawk_ids, recipient_label, token_hash, token_enc, expires_at, created_by)
values (pg_temp.ac('a'), 'squawk', array[pg_temp.fx('4','a')], 'Paint', 'h-editor-c', 'e', now() + interval '10 days', '71280000-0000-4000-a000-00000000000c');
reset role;
insert into mechanic_link (aircraft_id, kind, squawk_ids, recipient_label, token_hash, token_enc, expires_at, created_by)
values (pg_temp.ac('a'), 'squawk', array[pg_temp.fx('4','a')], 'Owner live', 'h-owner-2', 'e', now() + interval '30 days', '71280000-0000-4000-a000-00000000000a');
-- Lowering E to viewer revokes E's live links, and only theirs.
update aircraft_share set role = 'viewer' where aircraft_id = pg_temp.ac('a') and invited_email = 'e128@example.test';
do $$ begin
  assert (select revoked_at from mechanic_link where token_hash = 'h-editor') is not null, 'downgrade to viewer kept the editor''s link';
  assert (select revoked_at from mechanic_link where token_hash = 'h-editor-c') is null, 'downgrade of E revoked C''s link';
  assert (select revoked_at from mechanic_link where token_hash = 'h-owner-2') is null, 'downgrade revoked the owner''s link';
end $$;
-- Removing C's share revokes C's live links, and only theirs.
delete from aircraft_share where aircraft_id = pg_temp.ac('a') and invited_email = 'c128@example.test';
do $$ begin
  assert (select revoked_at from mechanic_link where token_hash = 'h-editor-c') is not null, 'share removal kept the editor''s link';
  assert (select revoked_at from mechanic_link where token_hash = 'h-owner-2') is null, 'share removal revoked the owner''s link';
end $$;

-- 0134: the push ledger is written only by the sync functions.
set local role authenticated;
set local request.jwt.claims = '{"sub":"71280000-0000-4000-a000-00000000000a","email":"a128@example.test"}';
do $$ begin
  insert into sync_mutation (user_id, id, aircraft_id, type, status)
  values ('71280000-0000-4000-a000-00000000000a', 'forged', pg_temp.ac('a'), 'squawk.update', 'ok');
  raise exception 'authenticated inserted its own receipt';
exception when insufficient_privilege then null; end $$;
do $$ begin
  update sync_mutation set status = 'ok' where id = 'r-conflict';
  raise exception 'authenticated updated its receipt';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform sync_private.store_ok_receipt('{"id":"forged","aircraftId":"71280000-0000-4000-a000-000000000001","type":"squawk.update"}', null, null);
  raise exception 'store_ok_receipt ran outside apply_sync_write';
exception when insufficient_privilege then null; end $$;
do $$ declare r jsonb; m jsonb; v timestamptz := (select updated_at from aircraft where id = pg_temp.ac('a')); begin
  m := jsonb_build_object('id', 'm-apply', 'aircraftId', pg_temp.ac('a'), 'type', 'aircraft.setSituation', 'base', v, 'payload', '{"situation":"in_shop"}'::jsonb);
  r := apply_sync_write(m, 'write_record', jsonb_build_object('p_table', 'aircraft', 'p_aircraft', pg_temp.ac('a'), 'p_id', pg_temp.ac('a'),
    'p_base', v, 'p_patch', '{"situation_override":"in_shop"}'::jsonb, 'p_delete', false));
  assert r->>'status' = 'ok', 'apply_sync_write: ' || r::text;
  assert (select status from sync_mutation where id = 'm-apply') = 'ok', 'receipt not stored';
  r := apply_sync_write(m, 'write_record', jsonb_build_object('p_table', 'aircraft', 'p_aircraft', pg_temp.ac('a'), 'p_id', pg_temp.ac('a'),
    'p_base', v, 'p_patch', '{"situation_override":"in_shop"}'::jsonb, 'p_delete', false));
  assert r->>'status' = 'ok' and (select count(*) from sync_mutation where id = 'm-apply') = 1, 'replay';
  r := record_sync_result('{"id":"m-conflict","aircraftId":"71280000-0000-4000-a000-000000000001","type":"squawk.update"}',
    '{"id":"m-conflict","status":"conflict"}', null);
  assert r->>'status' = 'conflict', 'record_sync_result conflict';
  assert resolve_sync_conflict('m-conflict', 'take_theirs'), 'resolve own conflict';
  assert not resolve_sync_conflict('m-conflict', 'take_theirs'), 'resolved twice';
  assert (select resolution from sync_mutation where id = 'm-conflict') = 'take_theirs', 'resolution';
end $$;
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"71280000-0000-4000-a000-00000000000b","email":"b128@example.test"}';
do $$ begin
  assert not resolve_sync_conflict('r-conflict', 'discard'), 'resolved another user''s conflict';
end $$;
reset role;
do $$ begin
  assert (select resolved_at from sync_mutation where id = 'r-conflict') is null, 'another user''s conflict changed';
  assert (select prosecdef from pg_proc where oid = 'public.record_sync_result(jsonb,jsonb,text)'::regprocedure), 'record_sync_result not definer';
  assert (select 'search_path=public, pg_temp' = any(proconfig) from pg_proc where oid = 'public.record_sync_result(jsonb,jsonb,text)'::regprocedure), 'record_sync_result search_path';
end $$;

-- Deleting an aircraft that has shares and links still cascades cleanly.
insert into aircraft_share (aircraft_id, invited_email, role, invited_by)
values (pg_temp.ac('b'), 'e128@example.test', 'editor', '71280000-0000-4000-a000-00000000000b');
insert into mechanic_link (aircraft_id, kind, squawk_ids, recipient_label, token_hash, token_enc, expires_at, created_by)
values (pg_temp.ac('b'), 'squawk', array[pg_temp.fx('4','b')], 'B', 'h-b', 'e', now() + interval '3 days', '71280000-0000-4000-a000-00000000000e');
delete from aircraft where id = pg_temp.ac('b');
do $$ begin
  assert not exists (select 1 from mechanic_link where token_hash = 'h-b'), 'link survived its aircraft';
end $$;

rollback;
