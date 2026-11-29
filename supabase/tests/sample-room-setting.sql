-- app_setting keys (0199, GRO-06): the shared AI provider keeps its values, the sample room's aircraft must be an
-- aircraft id, and any other key is refused. Rolls back.
begin;
insert into app_setting(key, value) values ('sample_room_aircraft', '01990000-0000-4000-b000-000000000001')
  on conflict (key) do update set value = excluded.value;
do $$ begin
  insert into app_setting(key, value) values ('shared_ai_provider', 'gemini') on conflict (key) do update set value = excluded.value;
  raise exception 'an unknown provider was accepted';
exception when check_violation then null; end $$;
do $$ begin
  update app_setting set value = 'N734DM' where key = 'sample_room_aircraft';
  raise exception 'a non-uuid sample aircraft was accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into app_setting(key, value) values ('anything_else', 'openai');
  raise exception 'an unknown key was accepted';
exception when check_violation then null; end $$;
insert into app_setting(key, value) values ('shared_ai_provider', 'openai') on conflict (key) do update set value = excluded.value;
rollback;
