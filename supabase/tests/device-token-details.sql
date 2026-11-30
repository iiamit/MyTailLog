-- Device record (0210, NAT-12): register_device_token stores the app version, locale and time zone; a call with
-- only token and platform still works; out-of-range details are dropped, not refused; a second account still takes
-- the token over. Rolls back.
begin;
insert into auth.users(id,email) values
  ('02100000-0000-4000-a000-00000000000a','push-a@example.test'),
  ('02100000-0000-4000-a000-00000000000b','push-b@example.test')
  on conflict (id) do nothing;

set local role authenticated;
set local request.jwt.claims = '{"sub":"02100000-0000-4000-a000-00000000000a","email":"push-a@example.test"}';
select register_device_token('tok-0210-a', 'ios', '2.0.0', 'en-US', 'America/New_York');
do $$ begin
  assert (select app_version from device_token where token = 'tok-0210-a') = '2.0.0', 'the app version is stored';
  assert (select locale from device_token where token = 'tok-0210-a') = 'en-US', 'the locale is stored';
  assert (select time_zone from device_token where token = 'tok-0210-a') = 'America/New_York', 'the time zone is stored';
  assert (select updated_at from device_token where token = 'tok-0210-a') is not null, 'the registration time is stored';
end $$;

-- An older build: token and platform only.
select register_device_token('tok-0210-old', 'android');
do $$ begin
  assert (select platform from device_token where token = 'tok-0210-old') = 'android', 'a two-argument call registers';
  assert (select app_version is null and locale is null and time_zone is null from device_token where token = 'tok-0210-old'),
    'a two-argument call stores no details';
end $$;

-- Details out of range are dropped; the device still registers.
select register_device_token('tok-0210-long', 'ios', repeat('9', 40), 'x', repeat('Z', 70));
do $$ begin
  assert (select app_version is null and locale is null and time_zone is null from device_token where token = 'tok-0210-long'),
    'out-of-range details are stored as null';
end $$;

-- The same phone signed into a second account moves to it, with that registration's details.
set local request.jwt.claims = '{"sub":"02100000-0000-4000-a000-00000000000b","email":"push-b@example.test"}';
select register_device_token('tok-0210-a', 'ios', '2.0.1', 'de-DE', 'Europe/Berlin');
do $$ begin
  assert (select user_id from device_token where token = 'tok-0210-a') = '02100000-0000-4000-a000-00000000000b', 'the token moved';
  assert (select time_zone from device_token where token = 'tok-0210-a') = 'Europe/Berlin', 'the new details replace the old';
end $$;
reset role;
do $$ begin
  assert (select count(*) from device_token where token = 'tok-0210-a') = 1, 'one row per token';
end $$;

-- Signed out: refused.
set local role anon;
do $$ begin
  perform register_device_token('tok-0210-anon', 'ios');
  raise exception 'a signed-out caller registered a device';
exception when insufficient_privilege then null; end $$;
reset role;
rollback;
