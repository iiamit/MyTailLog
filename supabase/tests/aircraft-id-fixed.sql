-- aircraft_id is fixed once set (0221, pen-test W8): an editor of A who owns B can't move A's squawk (or any row) to
-- B, the service role can't either, every public table with an aircraft_id carries the guard, and a null still
-- passes (ON DELETE SET NULL). Rolls back.
begin;
insert into auth.users(id,email) values
 ('02210000-0000-4000-a000-00000000000a','fix-owner@example.test'),
 ('02210000-0000-4000-a000-00000000000b','fix-editor@example.test')
on conflict (id) do nothing;
insert into aircraft(id,owner_id,tail_number) values
 ('02210000-0000-4000-b000-000000000001','02210000-0000-4000-a000-00000000000a','N221A'),
 ('02210000-0000-4000-b000-000000000002','02210000-0000-4000-a000-00000000000b','N221B');
insert into aircraft_share(aircraft_id,invited_email,role,invited_by) values
 ('02210000-0000-4000-b000-000000000001','fix-editor@example.test','editor','02210000-0000-4000-a000-00000000000a');
insert into squawk(id,aircraft_id,description) values
 ('02210000-0000-4000-c000-000000000001','02210000-0000-4000-b000-000000000001','Left brake squeals');
insert into maintenance_item(id,aircraft_id,kind,label) values
 ('02210000-0000-4000-c000-000000000002','02210000-0000-4000-b000-000000000001','annual','Annual');

do $$ begin
  assert not exists (
    select 1 from information_schema.columns c
      join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name
     where c.table_schema = 'public' and c.column_name = 'aircraft_id' and tb.table_type = 'BASE TABLE'
       and not exists (select 1 from pg_trigger g where g.tgrelid = format('public.%I', c.table_name)::regclass and g.tgname = 'aircraft_id_fixed')
  ), 'a table with aircraft_id has no aircraft_id_fixed trigger';
end $$;

set local role authenticated;
set local request.jwt.claims = '{"sub":"02210000-0000-4000-a000-00000000000b","email":"fix-editor@example.test"}';
do $$ begin
  assert can_edit_aircraft('02210000-0000-4000-b000-000000000001'), 'the editor edits A';
  update squawk set description = 'Left brake squeals on rollout' where id = '02210000-0000-4000-c000-000000000001';
  assert found, 'the editor can still edit the squawk itself';
end $$;
do $$ begin
  update squawk set aircraft_id = '02210000-0000-4000-b000-000000000002' where id = '02210000-0000-4000-c000-000000000001';
  raise exception 'an editor moved A''s squawk to their own aircraft';
exception when insufficient_privilege then null; end $$;
do $$ begin
  update maintenance_item set aircraft_id = '02210000-0000-4000-b000-000000000002' where id = '02210000-0000-4000-c000-000000000002';
  raise exception 'an editor moved A''s maintenance item to their own aircraft';
exception when insufficient_privilege then null; end $$;
reset role;

set local role service_role;
do $$ begin
  update squawk set aircraft_id = '02210000-0000-4000-b000-000000000002' where id = '02210000-0000-4000-c000-000000000001';
  raise exception 'the service role moved a squawk to another aircraft';
exception when insufficient_privilege then null; end $$;
do $$ begin
  update squawk set aircraft_id = aircraft_id, description = 'same aircraft' where id = '02210000-0000-4000-c000-000000000001';
  assert found, 'an update that keeps the aircraft passes';
end $$;
reset role;
-- Deleting the aircraft still works (cascades and SET NULL keys pass the guard).
delete from aircraft where id = '02210000-0000-4000-b000-000000000001';
rollback;
