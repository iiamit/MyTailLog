-- Security and correctness regressions for migrations 0122-0126, run after every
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

rollback;
