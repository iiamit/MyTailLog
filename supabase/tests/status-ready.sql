-- aircraft.status_ready_at (0196, GRO-04): stamped once, by whichever write completes Status ready (an annual's
-- last-done date plus a meter), never moved or cleared afterwards, never bumping updated_at on its own; and the admin funnel views read it, service role
-- only. Rolls back.
begin;
insert into auth.users(id,email,created_at) values
 ('01960000-0000-4000-a000-00000000000a','sr-owner@example.test', now() - interval '2 hours'),
 ('01960000-0000-4000-a000-00000000000b','sr-late@example.test', now() - interval '10 days')
on conflict (id) do nothing;
-- The profile trigger may already have made these rows; set what the views read.
insert into profile(id,email) values
 ('01960000-0000-4000-a000-00000000000a','sr-owner@example.test'),
 ('01960000-0000-4000-a000-00000000000b','sr-late@example.test')
on conflict (id) do nothing;
update profile set created_at = now() - interval '40 minutes', is_admin = false,
  signup_source = '{"landing":"/ads/cessna/172n","ref":"record-room-buyer","at":"2026-11-01T00:00:00Z"}'
 where id = '01960000-0000-4000-a000-00000000000a';
update profile set created_at = now() - interval '10 days', is_admin = false, signup_source = '{"landing":"/","at":"2026-11-01T00:00:00Z"}'
 where id = '01960000-0000-4000-a000-00000000000b';
insert into aircraft(id,owner_id,tail_number,updated_at) values
 ('01960000-0000-4000-b000-000000000001','01960000-0000-4000-a000-00000000000a','N196SR',now()),
 ('01960000-0000-4000-b000-000000000002','01960000-0000-4000-a000-00000000000a','N196SS',now() - interval '1 day'),
 ('01960000-0000-4000-b000-000000000003','01960000-0000-4000-a000-00000000000b','N196ST',now());

set local role authenticated;
set local request.jwt.claims = '{"sub":"01960000-0000-4000-a000-00000000000a","email":"sr-owner@example.test"}';

-- A meter alone is not Status ready.
update aircraft set enrollment_tach = 2100.5 where id = '01960000-0000-4000-b000-000000000001';
-- Neither is an annual with no last-done date.
insert into maintenance_item(aircraft_id,kind,label) values ('01960000-0000-4000-b000-000000000001','annual','Annual');
do $$ begin
  assert (select status_ready_at from aircraft where id='01960000-0000-4000-b000-000000000001') is null, 'stamped too early';
end $$;
-- The annual's last-done date completes it: stamped.
update maintenance_item set last_done_date = '2026-03-01' where aircraft_id = '01960000-0000-4000-b000-000000000001' and kind = 'annual';
reset role;
do $$ begin
  assert (select status_ready_at from aircraft where id='01960000-0000-4000-b000-000000000001') is not null,
    'an annual date plus an enrollment meter did not stamp status_ready_at';
end $$;
-- Never moved again: push the stamp back, then change the annual; it stays.
update aircraft set status_ready_at = now() - interval '30 minutes' where id = '01960000-0000-4000-b000-000000000001';
set local role authenticated;
set local request.jwt.claims = '{"sub":"01960000-0000-4000-a000-00000000000a","email":"sr-owner@example.test"}';
update maintenance_item set last_done_date = '2026-04-01' where aircraft_id = '01960000-0000-4000-b000-000000000001' and kind = 'annual';
insert into hours_reading(aircraft_id,tach,reading_date,source) values ('01960000-0000-4000-b000-000000000001',2110.0,'2026-11-01','manual');
reset role;
do $$ begin
  assert (select status_ready_at from aircraft where id='01960000-0000-4000-b000-000000000001') between now() - interval '31 minutes' and now() - interval '29 minutes',
    'the stamp moved after it was set';
end $$;

-- Annual first, then a reading: the reading completes it.
set local role authenticated;
set local request.jwt.claims = '{"sub":"01960000-0000-4000-a000-00000000000a","email":"sr-owner@example.test"}';
insert into maintenance_item(aircraft_id,kind,label,last_done_date) values ('01960000-0000-4000-b000-000000000002','annual','Annual','2026-05-01');
do $$ begin
  assert (select status_ready_at from aircraft where id='01960000-0000-4000-b000-000000000002') is null, 'an annual with no meter stamped';
end $$;
insert into hours_reading(aircraft_id,tach,reading_date,source) values ('01960000-0000-4000-b000-000000000002',900.0,'2026-11-01','manual');
reset role;
do $$ begin
  assert (select status_ready_at from aircraft where id='01960000-0000-4000-b000-000000000002') is not null, 'a reading did not complete Status ready';
  -- The stamp is bookkeeping: the aircraft's updated_at (a client's sync base) does not move.
  assert (select updated_at from aircraft where id='01960000-0000-4000-b000-000000000002') = now() - interval '1 day',
    'stamping status_ready_at bumped the aircraft''s updated_at';
end $$;

-- Annual first, then the enrollment hobbs: the aircraft update completes it.
insert into maintenance_item(aircraft_id,kind,label,last_done_date) values ('01960000-0000-4000-b000-000000000003','annual','Annual','2026-05-01');
do $$ declare r record; begin
  -- The client's own update returns the stamped row: the stamp is in the same row version as its edit.
  update aircraft set enrollment_hobbs = 512.3 where id = '01960000-0000-4000-b000-000000000003'
    returning status_ready_at, updated_at into r;
  assert r.status_ready_at is not null, 'an enrollment hobbs did not complete Status ready in the same row version';
  assert (select updated_at from aircraft where id='01960000-0000-4000-b000-000000000003') = r.updated_at,
    'the aircraft was updated again after the client''s edit';
end $$;
-- The late owner became ready 10 days after sign-up, outside every window.
update aircraft set status_ready_at = (select created_at from profile where id='01960000-0000-4000-a000-00000000000b') + interval '9 days'
 where id = '01960000-0000-4000-b000-000000000003';

-- The public sample room (GRO-06) is counted on its own, not as a room an owner sent: its rooms, views and
-- sign-ups (ref=sample-room) leave the owner columns as they were.
create temp table room_before on commit drop as select * from admin_room_funnel;
insert into app_setting(key,value) values ('sample_room_aircraft','01960000-0000-4000-b000-000000000003')
  on conflict (key) do update set value = excluded.value;
insert into record_room(id,aircraft_id,created_by,label,token_hash,token_enc,expires_at) values
 ('01960000-0000-4000-c000-000000000001','01960000-0000-4000-b000-000000000003','01960000-0000-4000-a000-00000000000b',
  'Public sample',repeat('cd',32),'enc',now() + interval '30 days');
insert into record_room_view(room_id,path,session_key) values
 ('01960000-0000-4000-c000-000000000001','/','sample-visitor-1'),
 ('01960000-0000-4000-c000-000000000001','/','sample-visitor-2');
update profile set signup_source = '{"landing":"/","ref":"sample-room","at":"2026-11-01T00:00:00Z"}'
 where id = '01960000-0000-4000-a000-00000000000b';
do $$
declare b record; a record;
begin
  select * into b from room_before;
  select * into a from admin_room_funnel;
  assert a.rooms_created = b.rooms_created and a.rooms_viewed = b.rooms_viewed and a.room_visitors_30d = b.room_visitors_30d,
    format('the sample room was counted as an owner''s room: %s', row_to_json(a));
  assert a.sample_visitors_30d = b.sample_visitors_30d + 2, 'the sample room''s visitors are counted on their own';
  assert a.sample_signups = b.sample_signups + 1 and a.room_signups = b.room_signups, 'sample-room sign-ups are their own row';
end $$;

-- The views, as the service role.
set local role service_role;
do $$
declare c record;
begin
  select * into c from admin_activation_cohorts where week = date_trunc('week', now() - interval '40 minutes')::date;
  assert c.signed_up >= 1 and c.ready_1h >= 1 and c.ready_24h >= 1 and c.ready_7d >= 1, format('the recent cohort reads %s', row_to_json(c));
  select * into c from admin_owner_activation where user_id = '01960000-0000-4000-a000-00000000000b';
  assert c.status_ready_at > c.signed_up_at + interval '7 days', 'the late owner reached Status ready after 7 days';
  assert (select ready_24h from admin_signups_by_landing where landing = '/ads/*') >= 1, 'landing /ads/cessna/172n groups under /ads/*';
  assert exists (select 1 from admin_signups_by_landing where landing = '/'), 'the home page is its own landing';
  assert (select room_signups from admin_room_funnel) >= 1, 'record-room sign-ups are counted';
end $$;
reset role;

-- Nobody signed in can read the admin views.
set local role authenticated;
set local request.jwt.claims = '{"sub":"01960000-0000-4000-a000-00000000000a","email":"sr-owner@example.test"}';
do $$ begin
  perform 1 from admin_activation_cohorts;
  raise exception 'a signed-in user read the activation cohorts';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform stamp_status_ready('01960000-0000-4000-b000-000000000001');
  raise exception 'a signed-in user called stamp_status_ready';
exception when insufficient_privilege then null; end $$;
reset role;

rollback;
