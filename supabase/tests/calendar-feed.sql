-- 0150 calendar feed (M12.1): owner-only management, tokens the database makes (32 random bytes, base64url) and
-- stores only as sha256, hashes nobody but the service role reads, one live feed per aircraft, and a transfer
-- that revokes it. Rolls back.
begin;
insert into auth.users(id,email) values
 ('01500000-0000-4000-a000-00000000000a','cal-owner@example.test'),
 ('01500000-0000-4000-a000-00000000000b','cal-editor@example.test'),
 ('01500000-0000-4000-a000-00000000000c','cal-buyer@example.test'),
 ('01500000-0000-4000-a000-00000000000d','cal-stranger@example.test')
on conflict (id) do nothing;
insert into aircraft(id,owner_id,tail_number) values
 ('01500000-0000-4000-b000-000000000001','01500000-0000-4000-a000-00000000000a','N150CF'),
 ('01500000-0000-4000-b000-000000000002','01500000-0000-4000-a000-00000000000d','N150XX');
insert into aircraft_share(aircraft_id,invited_email,role,invited_by) values
 ('01500000-0000-4000-b000-000000000001','cal-editor@example.test','editor','01500000-0000-4000-a000-00000000000a');

do $$ begin
  assert not has_table_privilege('anon', 'calendar_feed', 'SELECT'), 'anon may read calendar_feed';
  assert not has_table_privilege('authenticated', 'calendar_feed', 'INSERT'), 'authenticated may insert calendar_feed';
  assert not has_table_privilege('authenticated', 'calendar_feed', 'UPDATE'), 'authenticated may update calendar_feed';
  assert not has_table_privilege('authenticated', 'calendar_feed', 'DELETE'), 'authenticated may delete calendar_feed';
  assert not has_column_privilege('authenticated', 'calendar_feed', 'token_hash', 'SELECT'), 'token_hash readable by authenticated';
  assert has_column_privilege('authenticated', 'calendar_feed', 'revoked_at', 'SELECT'), 'owner cannot read feed metadata';
  assert not has_function_privilege('anon', 'rotate_calendar_feed(uuid)', 'EXECUTE'), 'anon may make feeds';
  assert not has_function_privilege('anon', 'revoke_calendar_feed(uuid)', 'EXECUTE'), 'anon may revoke feeds';
  assert has_function_privilege('authenticated', 'rotate_calendar_feed(uuid)', 'EXECUTE'), 'owners cannot make feeds';
end $$;

-- The owner makes a feed, then a new one: the first is revoked, one stays live.
set local role authenticated;
set local request.jwt.claims = '{"sub":"01500000-0000-4000-a000-00000000000a","email":"cal-owner@example.test"}';
do $$ declare r jsonb; tok1 text; begin
  r := rotate_calendar_feed('01500000-0000-4000-b000-000000000001');
  assert r ? 'id', 'rotate returned no id';
  tok1 := r->>'token';
  assert tok1 ~ '^[A-Za-z0-9_-]{43}$', 'token is not 32 bytes of base64url: ' || coalesce(tok1, 'null');
  r := rotate_calendar_feed('01500000-0000-4000-b000-000000000001');
  assert r->>'token' ~ '^[A-Za-z0-9_-]{43}$' and r->>'token' <> tok1, 'second token not fresh';
  perform set_config('cal.first', tok1, true);
  perform set_config('cal.live', r->>'token', true);
  assert (select count(id) from calendar_feed where aircraft_id = '01500000-0000-4000-b000-000000000001' and revoked_at is null) = 1, 'more than one live feed';
  assert (select count(id) from calendar_feed where aircraft_id = '01500000-0000-4000-b000-000000000001') = 2, 'owner cannot see the feed history';
end $$;
do $$ begin
  perform token_hash from calendar_feed limit 1;
  raise exception 'owner read token_hash';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into calendar_feed (aircraft_id, created_by, token_hash) values ('01500000-0000-4000-b000-000000000001', '01500000-0000-4000-a000-00000000000a', repeat('c', 64));
  raise exception 'direct insert accepted';
exception when insufficient_privilege then null; end $$;
do $$ begin
  update calendar_feed set revoked_at = null;
  raise exception 'direct un-revoke accepted';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform rotate_calendar_feed('01500000-0000-4000-b000-000000000001', repeat('a', 64));
  raise exception 'a caller-chosen token hash was accepted';
exception when undefined_function then null; end $$;
do $$ begin
  perform rotate_calendar_feed('01500000-0000-4000-b000-000000000002');
  raise exception 'made a feed for someone else''s aircraft';
exception when insufficient_privilege then null; end $$;

-- An editor (co-owner share) can neither make, revoke nor see the feed: it is the owner's.
set local request.jwt.claims = '{"sub":"01500000-0000-4000-a000-00000000000b","email":"cal-editor@example.test"}';
do $$ begin
  perform rotate_calendar_feed('01500000-0000-4000-b000-000000000001');
  raise exception 'editor made a feed';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform revoke_calendar_feed('01500000-0000-4000-b000-000000000001');
  raise exception 'editor revoked the feed';
exception when insufficient_privilege then null; end $$;
do $$ begin
  assert (select count(id) from calendar_feed) = 0, 'editor sees calendar feeds';
end $$;

-- A stranger sees nothing either.
set local request.jwt.claims = '{"sub":"01500000-0000-4000-a000-00000000000d","email":"cal-stranger@example.test"}';
do $$ begin
  assert (select count(id) from calendar_feed where aircraft_id = '01500000-0000-4000-b000-000000000001') = 0, 'stranger sees the feed';
end $$;

-- Only sha256(token) is stored, as the feed route computes it; the first token's row is revoked.
reset role;
do $$ begin
  assert exists (select 1 from calendar_feed where revoked_at is null
    and token_hash = encode(sha256(convert_to(current_setting('cal.live'), 'UTF8')), 'hex')), 'live token hash not stored as sha256(token)';
  assert exists (select 1 from calendar_feed where revoked_at is not null
    and token_hash = encode(sha256(convert_to(current_setting('cal.first'), 'UTF8')), 'hex')), 'first token not revoked';
  assert not exists (select 1 from calendar_feed where token_hash in (current_setting('cal.live'), current_setting('cal.first'))), 'raw token stored';
end $$;

-- Anon: no access at all.
reset role;
set local role anon;
do $$ begin
  perform id from calendar_feed limit 1;
  raise exception 'anon read calendar_feed';
exception when insufficient_privilege then null; end $$;
reset role;

-- Revoke: the owner turns it off once; a second call finds nothing live.
set local role authenticated;
set local request.jwt.claims = '{"sub":"01500000-0000-4000-a000-00000000000a","email":"cal-owner@example.test"}';
do $$ begin
  assert revoke_calendar_feed('01500000-0000-4000-b000-000000000001') = 1, 'live feed not revoked';
  assert revoke_calendar_feed('01500000-0000-4000-b000-000000000001') = 0, 'revoked twice';
  perform rotate_calendar_feed('01500000-0000-4000-b000-000000000001');
end $$;

-- A transfer to the buyer's account stops the seller's calendar URL.
do $$ begin
  perform transfer_aircraft('01500000-0000-4000-b000-000000000001', 'cal-buyer@example.test');
end $$;
reset role;
do $$ begin
  assert (select owner_id from aircraft where id = '01500000-0000-4000-b000-000000000001') = '01500000-0000-4000-a000-00000000000c', 'buyer does not own the aircraft';
  assert not exists (select 1 from calendar_feed where aircraft_id = '01500000-0000-4000-b000-000000000001' and revoked_at is null),
    'the seller''s calendar feed survived the transfer';
end $$;
-- The seller can no longer manage it.
set local role authenticated;
set local request.jwt.claims = '{"sub":"01500000-0000-4000-a000-00000000000a","email":"cal-owner@example.test"}';
do $$ begin
  perform rotate_calendar_feed('01500000-0000-4000-b000-000000000001');
  raise exception 'previous owner made a feed after the transfer';
exception when insufficient_privilege then null; end $$;
reset role;

-- Creation cap: 20 a day per aircraft, as for record rooms and mechanic links.
set local role authenticated;
set local request.jwt.claims = '{"sub":"01500000-0000-4000-a000-00000000000d","email":"cal-stranger@example.test"}';
do $$ begin
  for i in 1..20 loop
    perform rotate_calendar_feed('01500000-0000-4000-b000-000000000002');
  end loop;
  begin
    perform rotate_calendar_feed('01500000-0000-4000-b000-000000000002');
    raise exception 'the 21st feed of the day was accepted';
  exception when sqlstate 'PT429' then null; end;
end $$;
reset role;

rollback;
