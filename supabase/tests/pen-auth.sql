-- 0228 merged this with 0210 into one function: the installation id is passed by name.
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
select register_device_token('tok-phone-1', 'ios', p_installation => '0225aaaa-0000-4000-a000-000000000001');
reset role;
do $$ begin
  assert (select installation_id from device_token where token = 'tok-phone-1') = '0225aaaa-0000-4000-a000-000000000001',
    'the token is bound to the installation that registered it';
end $$;

-- Another account that knows the token but not the installation is refused, and the row stays with A.
set local role authenticated;
set local request.jwt.claims = '{"sub":"02250000-0000-4000-a000-00000000000c"}';
do $$ begin
  perform register_device_token('tok-phone-1', 'ios', p_installation => '0225cccc-0000-4000-a000-000000000009');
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
select register_device_token('tok-phone-1', 'ios', p_installation => '0225aaaa-0000-4000-a000-000000000001');
-- A new token for that installation replaces its old one.
select register_device_token('tok-phone-1b', 'ios', p_installation => '0225aaaa-0000-4000-a000-000000000001');
reset role;
do $$ begin
  assert (select user_id from device_token where token = 'tok-phone-1b') = '02250000-0000-4000-a000-00000000000b',
    'the hand-off on one phone moves the token';
  assert not exists (select 1 from device_token where token = 'tok-phone-1'), 'an installation keeps one token';
end $$;

-- A token registered without an installation id is bound firmly when its holder sends one.
set local role authenticated;
set local request.jwt.claims = '{"sub":"02250000-0000-4000-a000-00000000000a"}';
select register_device_token('tok-legacy', 'android');
select register_device_token('tok-legacy', 'android', p_installation => '0225aaaa-0000-4000-a000-000000000003');
reset role;
do $$ begin
  assert (select installation_id from device_token where token = 'tok-legacy') = '0225aaaa-0000-4000-a000-000000000003',
    'the holder binds its own token';
  assert not (select binding_provisional from device_token where token = 'tok-legacy'), 'and that binding is firm';
end $$;
set local role authenticated;
set local request.jwt.claims = '{"sub":"02250000-0000-4000-a000-00000000000c"}';
do $$ begin
  perform register_device_token('tok-legacy', 'android', p_installation => '0225cccc-0000-4000-a000-000000000002');
  raise exception 'a firmly bound token was claimed by another account';
exception when insufficient_privilege then null; end $$;
reset role;

-- The holder re-registering with a new installation id (a reinstall that lost its Keychain / Keystore id) is allowed.
set local role authenticated;
set local request.jwt.claims = '{"sub":"02250000-0000-4000-a000-00000000000a"}';
select register_device_token('tok-legacy', 'android', p_installation => '0225aaaa-0000-4000-a000-000000000005');
reset role;
do $$ begin
  assert (select installation_id from device_token where token = 'tok-legacy') = '0225aaaa-0000-4000-a000-000000000005',
    'the holder can rebind after losing its installation id';
end $$;

-- Claim then bind: another account that takes a token held without an installation id and binds it to its
-- own installation gets only a provisional binding, so the phone that really holds the token, registering
-- later with its own installation id, takes it back instead of getting token_in_use forever.
set local role authenticated;
set local request.jwt.claims = '{"sub":"02250000-0000-4000-a000-00000000000a"}';
select register_device_token('tok-legacy-2', 'android');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"02250000-0000-4000-a000-00000000000c"}';
select register_device_token('tok-legacy-2', 'android');
select register_device_token('tok-legacy-2', 'android', p_installation => '0225cccc-0000-4000-a000-000000000002');
reset role;
do $$ begin
  assert (select installation_id from device_token where token = 'tok-legacy-2') = '0225cccc-0000-4000-a000-000000000002',
    'the claimant''s installation is recorded';
  assert (select binding_provisional from device_token where token = 'tok-legacy-2'), 'but only provisionally';
end $$;
set local role authenticated;
set local request.jwt.claims = '{"sub":"02250000-0000-4000-a000-00000000000a"}';
select register_device_token('tok-legacy-2', 'android', p_installation => '0225aaaa-0000-4000-a000-000000000004');
reset role;
do $$ begin
  assert (select user_id from device_token where token = 'tok-legacy-2') = '02250000-0000-4000-a000-00000000000a',
    'the real phone takes its token back';
  assert (select installation_id from device_token where token = 'tok-legacy-2') = '0225aaaa-0000-4000-a000-000000000004',
    'bound to the real phone''s installation';
end $$;

-- Anonymous callers cannot register at all.
set local role anon;
do $$ begin
  perform register_device_token('tok-anon', 'ios', p_installation => null);
  raise exception 'anon registered a device token';
exception when insufficient_privilege then null; end $$;
reset role;

-- ---------------------------------------------------------------- PEN-06: oauth_client CHECKs (0226)
-- A direct PostgREST write (the authenticated role, RLS satisfied by owner_id) must still pass the redirect and name rules.
set local role authenticated;
set local request.jwt.claims = '{"sub":"02250000-0000-4000-a000-00000000000c"}';
do $$
declare bad text;
begin
  foreach bad in array array[
    'javascript:alert(document.cookie)', 'JavaScript://%0aalert(1)', 'data:text/html,hi', 'com.evil.app:/cb',
    'http://evil.example/cb', 'https://mytaillog.com@evil.example/cb', 'https://evil.example/cb#frag',
    'https://evil.example/c b', E'https://evil.example/cb\n', 'https://', 'ftp://evil.example/'
  ] loop
    begin
      insert into oauth_client (owner_id, name, redirect_uris, scopes)
      values ('02250000-0000-4000-a000-00000000000c', 'Hangar Sync', array[bad], array['openid']);
      raise exception 'redirect % was accepted', bad;
    exception when check_violation then null;
    end;
  end loop;
end $$;
do $$ begin
  insert into oauth_client (owner_id, name, redirect_uris, scopes)
  values ('02250000-0000-4000-a000-00000000000c', 'Hangar Sync', array['https://ok.example/cb', 'javascript:alert(1)'], array['openid']);
  raise exception 'one bad redirect among good ones was accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into oauth_client (owner_id, name, redirect_uris, scopes)
  values ('02250000-0000-4000-a000-00000000000c', 'Hangar Sync', '{}', array['openid']);
  raise exception 'a client with no redirect was accepted';
exception when check_violation then null; end $$;
do $$
declare bad text;
begin
  foreach bad in array array['MyTailLog Official Export', 'my tail log backup', 'My-Tai1-Log', 'MYTAILL0G', '', '   ', E'Sync\u0007',
                             E'MyTаilLog', E'MyTaılLog', E'ＭyTailLog', E'Café Sync'] loop
    begin
      insert into oauth_client (owner_id, name, redirect_uris, scopes)
      values ('02250000-0000-4000-a000-00000000000c', bad, array['https://ok.example/cb'], array['openid']);
      raise exception 'name % was accepted', bad;
    exception when check_violation then null;
    end;
  end loop;
end $$;
-- Good clients are accepted: https with a port, path and query, and each loopback form.
insert into oauth_client (client_id, owner_id, name, redirect_uris, scopes)
values ('pen06-good', '02250000-0000-4000-a000-00000000000c', 'Hangar Sync',
        array['https://hangar.example:8443/oauth/cb?x=1', 'http://localhost:3000/cb', 'http://127.0.0.1/cb', 'http://[::1]:8080/'],
        array['openid']);
-- An update is checked too: a good client can't be switched to a javascript: redirect.
do $$ begin
  update oauth_client set redirect_uris = array['javascript:alert(1)'] where client_id = 'pen06-good';
  raise exception 'an update to a javascript: redirect was accepted';
exception when check_violation then null; end $$;
do $$ begin
  update oauth_client set name = 'MyTailLog' where client_id = 'pen06-good';
  raise exception 'an update to a MyTailLog name was accepted';
exception when check_violation then null; end $$;
reset role;
do $$ begin
  assert (select redirect_uris[1] from oauth_client where client_id = 'pen06-good') = 'https://hangar.example:8443/oauth/cb?x=1',
    'the refused update left the client as it was';
end $$;

-- ---------------------------------------------------------------- PEN-11: AI provenance columns (0227)
do $$
declare t text;
begin
  foreach t in array array['item_completion','equipment_proposal','scanned_document','oil_analysis_sample','aircraft_inbox'] loop
    assert (select count(*) from information_schema.columns where table_schema = 'public' and table_name = t
            and column_name in ('ai_model','ai_prompt_version')) = 2, format('%s records model and prompt version', t);
  end loop;
  assert exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'log_entry' and column_name = 'ai_prompt_version'),
    'log_entry records the prompt version next to extraction_model';
  assert pg_get_functiondef('public.replace_page_extraction(uuid,timestamptz,jsonb,jsonb,uuid[])'::regprocedure) like '%r.ai_prompt_version%',
    'the page reader stores each entry''s prompt version';
  assert (select count(*) from pg_proc where proname = 'complete_inbox_analysis' and pronamespace = 'public'::regnamespace) = 1,
    'one complete_inbox_analysis, so a five-argument call is not ambiguous';
end $$;

-- maintenance_item keeps the scan's provenance only while its dates are the scan's.
insert into aircraft (id, owner_id, tail_number) values ('02270000-0000-4000-a000-000000000001', '02250000-0000-4000-a000-00000000000a', 'N227PA');
insert into maintenance_item (id, aircraft_id, kind, label, last_done_date) values
  ('02270000-0000-4000-a000-000000000002', '02270000-0000-4000-a000-000000000001', 'annual', 'Annual', '2025-01-01');
-- The scan's write stamps provenance with a fresh ai_updated_at: kept.
update maintenance_item set last_done_date = '2025-06-01', ai_model = 'm1', ai_prompt_version = 'maintenance@2',
  ai_updated_at = '2026-11-29T10:00:00Z' where id = '02270000-0000-4000-a000-000000000002';
do $$ begin
  assert (select ai_model from maintenance_item where id = '02270000-0000-4000-a000-000000000002') = 'm1', 'the scan''s provenance is kept';
end $$;
-- A change that touches nothing about the dates keeps it too.
update maintenance_item set notes = 'checked' where id = '02270000-0000-4000-a000-000000000002';
do $$ begin
  assert (select ai_prompt_version from maintenance_item where id = '02270000-0000-4000-a000-000000000002') = 'maintenance@2',
    'an unrelated edit keeps provenance';
end $$;
-- A person's edit of the last-done date (no new ai_updated_at) clears it.
update maintenance_item set last_done_date = '2025-07-01' where id = '02270000-0000-4000-a000-000000000002';
do $$ begin
  assert (select ai_model is null and ai_prompt_version is null and ai_updated_at is null
            from maintenance_item where id = '02270000-0000-4000-a000-000000000002'),
    'a later edit of the dates drops the scan''s provenance';
end $$;

rollback;
