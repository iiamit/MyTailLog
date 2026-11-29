-- 0121 (SEC-03): document.mime_type accepts only the four inline types, and API
-- roles can't rewrite upload metadata. Rollback-only; owner A, editor E and the
-- legacy rows come from seed-before-0069 and seed-before-0121.
begin;

-- Legacy values were normalized, not left to fail later edits.
do $$ begin
  assert (select mime_type from document where id = '12100000-0000-4000-a000-000000000001') = 'image/png', 'odd-case type normalized';
  assert (select mime_type from document where id = '12100000-0000-4000-a000-000000000002') is null, 'disallowed type cleared';
  assert (select mime_type from document where id = '12100000-0000-4000-a000-000000000003') = 'application/pdf', 'allowed type kept';
  assert (select convalidated from pg_constraint where conname = 'document_mime_allowed'), 'constraint validated';
end $$;

-- Even a privileged writer can't store a type outside the list.
do $$ begin
  update document set mime_type = 'image/svg+xml' where id = '12100000-0000-4000-a000-000000000003';
  raise exception 'privileged svg mime accepted';
exception when check_violation then null; end $$;

set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-00000000000e","email":"editor@example.test"}';

-- The PostgREST PATCH from the SEC-03 exploit: refused by the column revoke.
do $$ begin
  update document set mime_type = 'image/svg+xml' where id = '12100000-0000-4000-a000-000000000003';
  raise exception 'editor PATCH of mime_type accepted';
exception when insufficient_privilege then null; end $$;
do $$ begin
  update document set storage_path = '10000000-0000-0000-0000-000000000001/docs/other.pdf' where id = '12100000-0000-4000-a000-000000000003';
  raise exception 'editor PATCH of storage_path accepted';
exception when insufficient_privilege then null; end $$;
-- …and through the shared compare-and-write RPC.
do $$ declare stamp timestamptz; begin
  select updated_at into stamp from document where id = '12100000-0000-4000-a000-000000000003';
  begin
    perform write_record('document', '10000000-0000-0000-0000-000000000001', '12100000-0000-4000-a000-000000000003', stamp, '{"mime_type":"image/svg+xml"}');
    raise exception 'write_record mime_type patch accepted';
  exception when insufficient_privilege then null; end;
end $$;

-- A new row with a disallowed type is refused by the CHECK; an allowed one is stored.
do $$ begin
  insert into document (aircraft_id, type, title, mime_type) values ('10000000-0000-0000-0000-000000000001', 'other', 'Evil', 'image/svg+xml');
  raise exception 'svg insert accepted';
exception when check_violation then null; end $$;
insert into document (id, aircraft_id, type, title, mime_type)
  values ('12100000-0000-4000-a000-000000000004', '10000000-0000-0000-0000-000000000001', 'other', 'Photo', 'image/webp');

-- The fields the Vault edits still save, directly and through write_record.
update document set title = 'Registration (renewed)', notes = 'Renewed', track_expiry = true, expires_on = '2029-03-31'
  where id = '12100000-0000-4000-a000-000000000003';
do $$ declare stamp timestamptz; result jsonb; begin
  select updated_at into stamp from document where id = '12100000-0000-4000-a000-000000000004';
  result := write_record('document', '10000000-0000-0000-0000-000000000001', '12100000-0000-4000-a000-000000000004', stamp, '{"title":"Prop photo","type":"other"}');
  assert result->>'status' = 'ok', 'write_record title edit refused: ' || result::text;
  assert (select title from document where id = '12100000-0000-4000-a000-000000000003') = 'Registration (renewed)', 'direct edit lost';
end $$;

reset role;
rollback;
