-- Onboarding lifecycle stages (0197, GRO-07): "Status ready, reminders off" and "annual within 60 days", each once
-- per account, after any setup email still due, never inside the 3-day gap; and their outcome view (GRO-04).
-- Rolls back.
begin;
update onboarding_email_campaign set enabled = true, launched_at = now() - interval '1 year', quiet_until = null, relaunch_starts_at = null;
insert into auth.users(id,email) values
 ('01970000-0000-4000-a000-00000000000a','os-ready@example.org'),
 ('01970000-0000-4000-a000-00000000000b','os-annual@example.org'),
 ('01970000-0000-4000-a000-00000000000c','os-remindon@example.org'),
 ('01970000-0000-4000-a000-00000000000d','os-new@example.org')
on conflict (id) do nothing;
update auth.users set email_confirmed_at = now() where id::text like '01970000-%';
insert into profile(id,email) values
 ('01970000-0000-4000-a000-00000000000a','os-ready@example.org'),
 ('01970000-0000-4000-a000-00000000000b','os-annual@example.org'),
 ('01970000-0000-4000-a000-00000000000c','os-remindon@example.org'),
 ('01970000-0000-4000-a000-00000000000d','os-new@example.org')
on conflict (id) do nothing;
update profile set created_at = now() - interval '20 days', is_admin = false, onboarding_opt_out = false, preferences = '{}'
 where id in ('01970000-0000-4000-a000-00000000000a','01970000-0000-4000-a000-00000000000b','01970000-0000-4000-a000-00000000000d');
update profile set created_at = now() - interval '20 days', is_admin = false, onboarding_opt_out = false, preferences = '{"notify_due":true}'
 where id = '01970000-0000-4000-a000-00000000000c';
-- A direct profile write must not plant a value that breaks the lifecycle query's boolean cast.
set local role authenticated;
set local request.jwt.claims = '{"sub":"01970000-0000-4000-a000-00000000000a"}';
do $$
declare bad jsonb;
begin
  update profile set preferences = '{"notify_due":true}' where id = auth.uid();
  assert found, 'the owner can update their reminder preference';
  for bad in select value from jsonb_array_elements('["garbage","true",1,{},[]]'::jsonb) loop
    begin
      update profile set preferences = jsonb_build_object('notify_due', bad) where id = auth.uid();
      raise exception 'malformed reminder preference was accepted: %', bad;
    exception when check_violation then null;
    end;
  end loop;
  update profile set preferences = '{"notify_due":null}' where id = auth.uid();
  update profile set preferences = '{}' where id = auth.uid();
end $$;
reset role;

-- Aircraft added today, so no setup email is due for them yet.
insert into aircraft(id,owner_id,tail_number,enrollment_tach) values
 ('01970000-0000-4000-b000-000000000001','01970000-0000-4000-a000-00000000000a','N197OA',1000),
 ('01970000-0000-4000-b000-000000000002','01970000-0000-4000-a000-00000000000b','N197OB',1000),
 ('01970000-0000-4000-b000-000000000003','01970000-0000-4000-a000-00000000000c','N197OC',1000);
-- Ready: annual last done eight months ago (due in about four months), stamped ready two days ago.
insert into maintenance_item(aircraft_id,kind,label,last_done_date) values
 ('01970000-0000-4000-b000-000000000001','annual','Annual', (current_date - interval '8 months')::date),
 ('01970000-0000-4000-b000-000000000003','annual','Annual', (current_date - interval '8 months')::date);
-- Annual: next due in 30 days.
insert into maintenance_item(aircraft_id,kind,label,last_done_date,next_due_date) values
 ('01970000-0000-4000-b000-000000000002','annual','Annual', (current_date - interval '11 months')::date, current_date + 30);
update aircraft set status_ready_at = now() - interval '2 days'
 where id in ('01970000-0000-4000-b000-000000000001','01970000-0000-4000-b000-000000000002','01970000-0000-4000-b000-000000000003');

do $$
declare got text;
begin
  select stage into got from onboarding_email_candidates() where user_id = '01970000-0000-4000-a000-00000000000a';
  assert got = 'reminders_off', format('ready with reminders off got %s', got);
  select stage into got from onboarding_email_candidates() where user_id = '01970000-0000-4000-a000-00000000000b';
  assert got = 'annual_handoff', format('annual in 30 days got %s (the annual comes before reminders)', got);
  assert not exists (select 1 from onboarding_email_candidates() where user_id = '01970000-0000-4000-a000-00000000000c'),
    'reminders on and no annual soon: nothing to send';
  -- Setup is unchanged: an account with no aircraft after a day still gets the aircraft email.
  select stage into got from onboarding_email_candidates() where user_id = '01970000-0000-4000-a000-00000000000d';
  assert got = 'aircraft', format('the setup stage changed: %s', got);
  assert (select aircraft_id from onboarding_email_candidates() where user_id = '01970000-0000-4000-a000-00000000000b') = '01970000-0000-4000-b000-000000000002',
    'the annual email names the aircraft whose annual is due';
end $$;

-- Sent: the annual email goes once; inside the 3-day gap nothing else goes either.
insert into onboarding_email_log(user_id,stage,sent_at) values ('01970000-0000-4000-a000-00000000000b','annual_handoff', now() - interval '1 day');
do $$ begin
  assert not exists (select 1 from onboarding_email_candidates() where user_id = '01970000-0000-4000-a000-00000000000b'),
    'an email inside the 3-day gap';
end $$;
update onboarding_email_log set sent_at = now() - interval '4 days' where user_id = '01970000-0000-4000-a000-00000000000b';
do $$ begin
  assert (select stage from onboarding_email_candidates() where user_id = '01970000-0000-4000-a000-00000000000b') = 'reminders_off',
    'after the gap, the next lifecycle stage';
end $$;
-- Three setup nudges already sent do not block the lifecycle stages.
insert into onboarding_email_log(user_id,stage,sent_at) values
 ('01970000-0000-4000-a000-00000000000a','aircraft', now() - interval '19 days'),
 ('01970000-0000-4000-a000-00000000000a','logbooks', now() - interval '15 days'),
 ('01970000-0000-4000-a000-00000000000a','extract', now() - interval '10 days');
do $$ begin
  assert (select stage from onboarding_email_candidates() where user_id = '01970000-0000-4000-a000-00000000000a') = 'reminders_off',
    'the setup cap blocked a lifecycle stage';
end $$;

-- Outcomes: a record room made after the annual email counts as its next milestone.
insert into record_room(aircraft_id,created_by,label,token_hash,token_enc,expires_at)
 values ('01970000-0000-4000-b000-000000000002','01970000-0000-4000-a000-00000000000b','IA', repeat('cd',32), 'enc', now() + interval '30 days');
do $$
declare o record;
begin
  select * into o from admin_onboarding_stage_outcomes where stage = 'annual_handoff';
  assert o.sent >= 1 and o.reached_next >= 1, format('annual outcome %s', row_to_json(o));
  assert o.next_milestone = 'made a record room within 14 days';
end $$;
-- A stage outside the list is still refused.
do $$ begin
  insert into onboarding_email_log(user_id,stage) values ('01970000-0000-4000-a000-00000000000c','marketing');
  raise exception 'an unknown stage was accepted';
exception when check_violation then null; end $$;

rollback;
