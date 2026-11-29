-- Auth hardening (PEN-06, PEN-09, PEN-11). Rolls back.
begin;
insert into auth.users(id, email) values
  ('02250000-0000-4000-a000-00000000000a', 'phone-a@example.test'),
  ('02250000-0000-4000-a000-00000000000b', 'phone-b@example.test'),
  ('02250000-0000-4000-a000-00000000000c', 'attacker@example.test')
on conflict (id) do nothing;

-- ---------------------------------------------------------------- PEN-09: push tokens bound to an installation (0225)
set local role authenticated;
set local request.jwt.claims = '{"sub":"02250000-0000-4000-a000-00000000000a"}';
select register_device_token('tok-phone-1', 'ios', '0225aaaa-0000-4000-a000-000000000001');
reset role;
do $$ begin
  assert (select installation_id from device_token where token = 'tok-phone-1') = '0225aaaa-0000-4000-a000-000000000001',
    'the token is bound to the installation that registered it';
end $$;

-- Another account that knows the token but not the installation is refused, and the row stays with A.
set local role authenticated;
set local request.jwt.claims = '{"sub":"02250000-0000-4000-a000-00000000000c"}';
do $$ begin
  perform register_device_token('tok-phone-1', 'ios', '0225cccc-0000-4000-a000-000000000009');
  raise exception 'a token bound to another installation was claimed';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform register_device_token('tok-phone-1', 'ios');
  raise exception 'the two-argument form claimed a bound token';
exception when insufficient_privilege then null; end $$;
reset role;
do $$ begin
  assert (select user_id from device_token where token = 'tok-phone-1') = '02250000-0000-4000-a000-00000000000a',
    'a refused claim leaves the row with its owner';
end $$;

-- The same phone signed into a second account (same installation id) still moves the token.
set local role authenticated;
set local request.jwt.claims = '{"sub":"02250000-0000-4000-a000-00000000000b"}';
select register_device_token('tok-phone-1', 'ios', '0225aaaa-0000-4000-a000-000000000001');
-- A new token for that installation replaces its old one.
select register_device_token('tok-phone-1b', 'ios', '0225aaaa-0000-4000-a000-000000000001');
reset role;
do $$ begin
  assert (select user_id from device_token where token = 'tok-phone-1b') = '02250000-0000-4000-a000-00000000000b',
    'the hand-off on one phone moves the token';
  assert not exists (select 1 from device_token where token = 'tok-phone-1'), 'an installation keeps one token';
end $$;

-- An older app (no installation id) claims an unbound token as before, then binds it when it updates.
set local role authenticated;
set local request.jwt.claims = '{"sub":"02250000-0000-4000-a000-00000000000a"}';
select register_device_token('tok-legacy', 'android');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"02250000-0000-4000-a000-00000000000c"}';
select register_device_token('tok-legacy', 'android');
select register_device_token('tok-legacy', 'android', '0225cccc-0000-4000-a000-000000000002');
reset role;
do $$ begin
  assert (select installation_id from device_token where token = 'tok-legacy') = '0225cccc-0000-4000-a000-000000000002',
    'an unbound token is bound on its next registration with an installation id';
end $$;

-- Anonymous callers cannot register at all.
set local role anon;
do $$ begin
  perform register_device_token('tok-anon', 'ios', null);
  raise exception 'anon registered a device token';
exception when insufficient_privilege then null; end $$;
reset role;

rollback;
