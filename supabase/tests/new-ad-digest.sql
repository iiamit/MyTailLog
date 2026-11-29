-- 0151/0152 new-AD line (M12.2): first_seen_at is set once and survives the weekly upsert, and reminder_log takes
-- the 'new_ad' kind once per user, aircraft, AD and channel. Rolls back.
begin;
insert into auth.users(id,email) values ('01510000-0000-4000-a000-00000000000a','newad-owner@example.test') on conflict (id) do nothing;
insert into aircraft(id,owner_id,tail_number) values ('01510000-0000-4000-b000-000000000001','01510000-0000-4000-a000-00000000000a','N151AD');

insert into ad_catalog (ad_number, title, makes, models, updated_at)
  values ('P151-01-01', 'Airworthiness Directives; Lycoming Engines', '{lycoming}', '{O320}', now() - interval '3 days');
do $$ declare seen timestamptz; begin
  select first_seen_at into seen from ad_catalog where ad_number = 'P151-01-01';
  assert seen is not null, 'first_seen_at not set on insert';
  -- The ingest route's upsert names only the FAA columns.
  insert into ad_catalog (ad_number, title, makes, models)
    values ('P151-01-01', 'Airworthiness Directives; Lycoming Engines (revised)', '{lycoming}', '{O320}')
    on conflict (ad_number) do update set title = excluded.title, makes = excluded.makes, models = excluded.models;
  assert (select first_seen_at from ad_catalog where ad_number = 'P151-01-01') = seen, 'the upsert moved first_seen_at';
end $$;

insert into reminder_log (user_id, aircraft_id, item_key, due_signature, kind, channel, nth)
  values ('01510000-0000-4000-a000-00000000000a', '01510000-0000-4000-b000-000000000001', 'newad:P151-01-01', 'P151-01-01', 'new_ad', 'email', 1);
do $$ begin
  insert into reminder_log (user_id, aircraft_id, item_key, due_signature, kind, channel, nth)
    values ('01510000-0000-4000-a000-00000000000a', '01510000-0000-4000-b000-000000000001', 'newad:P151-01-01', 'P151-01-01', 'new_ad', 'email', 1);
  raise exception 'the same AD line was logged twice on one channel';
exception when unique_violation then null; end $$;
-- The inbox is its own channel.
insert into reminder_log (user_id, aircraft_id, item_key, due_signature, kind, channel, nth)
  values ('01510000-0000-4000-a000-00000000000a', '01510000-0000-4000-b000-000000000001', 'newad:P151-01-01', 'P151-01-01', 'new_ad', 'in_app', 1);
do $$ begin
  insert into reminder_log (user_id, aircraft_id, item_key, due_signature, kind, channel, nth)
    values ('01510000-0000-4000-a000-00000000000a', '01510000-0000-4000-b000-000000000001', 'x', 'x', 'not_a_kind', 'email', 1);
  raise exception 'reminder_log took an unknown kind';
exception when check_violation then null; end $$;
-- 0151 adds the check NOT VALID (no scan under ACCESS EXCLUSIVE); 0152 validates it.
do $$ begin
  assert (select convalidated from pg_constraint where conname = 'reminder_log_kind_check' and conrelid = 'reminder_log'::regclass),
    'reminder_log_kind_check left unvalidated';
  assert (select attnotnull from pg_attribute where attrelid = 'ad_catalog'::regclass and attname = 'first_seen_at'), 'first_seen_at nullable';
end $$;

rollback;
