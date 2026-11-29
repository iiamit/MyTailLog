-- Claimable transfer to a buyer with no account (0195, owner decision 3). The owner leaves a pending transfer for an
-- email; ownership moves only when the signed-in account with that email claims it. Covers: owner-only RLS and no
-- direct writes, one pending transfer per aircraft, a claim by the wrong email refused, expiry, cancel, double claim,
-- a claim after the aircraft changed hands, and the effects of a claim (owner, buyer share removed, old owner kept as
-- viewer, record rooms revoked). Rolls back.
begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('01950000-0000-4000-a000-00000000000a','pt-seller@example.test',now()),
 ('01950000-0000-4000-a000-00000000000b','pt-buyer@example.test',now()),
 ('01950000-0000-4000-a000-00000000000c','pt-other@example.test',now()),
 ('01950000-0000-4000-a000-00000000000d','pt-unconfirmed@example.test',null)
on conflict (id) do nothing;
insert into aircraft(id,owner_id,tail_number) values
 ('01950000-0000-4000-b000-000000000001','01950000-0000-4000-a000-00000000000a','N195PT'),
 ('01950000-0000-4000-b000-000000000002','01950000-0000-4000-a000-00000000000a','N195PU');
-- The buyer was already a viewer; the claim replaces that share with ownership.
insert into aircraft_share(aircraft_id,invited_email,role,invited_by) values
 ('01950000-0000-4000-b000-000000000001','pt-buyer@example.test','viewer','01950000-0000-4000-a000-00000000000a');
insert into record_room(id,aircraft_id,created_by,label,token_hash,token_enc,expires_at) values
 ('01950000-0000-4000-c000-000000000001','01950000-0000-4000-b000-000000000001','01950000-0000-4000-a000-00000000000a',
  'Buyer', repeat('ab',32), 'enc', now() + interval '30 days');

set local role authenticated;

-- Only the owner can leave a pending transfer.
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000c","email":"pt-other@example.test"}';
do $$ begin
  perform create_pending_transfer('01950000-0000-4000-b000-000000000001','pt-buyer@example.test',repeat('01',32),'none');
  raise exception 'a stranger left a pending transfer';
exception when insufficient_privilege then null; end $$;

set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000a","email":"pt-seller@example.test"}';
do $$ declare r jsonb; begin
  r := create_pending_transfer('01950000-0000-4000-b000-000000000001',' PT-Buyer@Example.test ',repeat('01',32),'viewer');
  assert r->>'tail' = 'N195PT', 'the tail comes back';
  assert (r->>'expires_at')::timestamptz between now() + interval '13 days 23 hours' and now() + interval '14 days 1 minute',
    'the link lasts 14 days';
end $$;
do $$ begin
  assert (select buyer_email from pending_transfer where aircraft_id='01950000-0000-4000-b000-000000000001') = 'pt-buyer@example.test',
    'the buyer email is stored lower-cased and trimmed';
  assert (select owner_id from aircraft where id='01950000-0000-4000-b000-000000000001') = '01950000-0000-4000-a000-00000000000a',
    'ownership does not move when the transfer is left';
end $$;
-- One pending transfer per aircraft.
do $$ begin
  perform create_pending_transfer('01950000-0000-4000-b000-000000000001','pt-other@example.test',repeat('02',32),'none');
  raise exception 'a second pending transfer was accepted';
exception when unique_violation then null; end $$;
-- Not to the owner's own email.
do $$ begin
  perform create_pending_transfer('01950000-0000-4000-b000-000000000002','pt-seller@example.test',repeat('03',32),'none');
  raise exception 'a transfer to the owner was accepted';
exception when invalid_parameter_value then null; end $$;
-- No direct writes, and the owner cannot read the hash.
do $$ begin
  insert into pending_transfer(aircraft_id,from_owner,buyer_email,token_hash)
    values ('01950000-0000-4000-b000-000000000002','01950000-0000-4000-a000-00000000000a','x@example.test',repeat('04',32));
  raise exception 'a direct insert was accepted';
exception when insufficient_privilege then null; end $$;
do $$ begin
  update pending_transfer set expires_at = now() + interval '20 days';
  raise exception 'a direct update was accepted';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform token_hash from pending_transfer;
  raise exception 'the owner read the token hash';
exception when insufficient_privilege then null; end $$;
do $$ begin
  assert (select count(*) from pending_transfer) = 1, 'the owner sees their pending transfer';
end $$;

-- RLS: the buyer and a stranger see nothing.
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000b","email":"pt-buyer@example.test"}';
do $$ begin assert (select count(*) from pending_transfer) = 0, 'the buyer read the pending transfer'; end $$;
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000c","email":"pt-other@example.test"}';
do $$ begin assert (select count(*) from pending_transfer) = 0, 'a stranger read the pending transfer'; end $$;

-- A claim by another account, even one that forges the buyer's email in its token claims, is refused.
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000c","email":"pt-buyer@example.test"}';
do $$ begin
  perform claim_pending_transfer(repeat('01',32));
  raise exception 'the wrong account claimed the transfer';
exception when insufficient_privilege then
  if sqlerrm not like '%different email%' then raise; end if;
end $$;
-- An unknown token.
do $$ begin
  perform claim_pending_transfer(repeat('ff',32));
  raise exception 'an unknown token was accepted';
exception when no_data_found then null; end $$;

-- The buyer claims it.
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000b","email":"pt-buyer@example.test"}';
do $$ declare r jsonb; begin
  r := claim_pending_transfer(repeat('01',32));
  assert r->>'aircraft_id' = '01950000-0000-4000-b000-000000000001', 'the claim returns the aircraft';
end $$;
reset role;
do $$ begin
  assert (select owner_id from aircraft where id='01950000-0000-4000-b000-000000000001') = '01950000-0000-4000-a000-00000000000b',
    'the buyer owns the aircraft after the claim';
  assert not exists (select 1 from aircraft_share where aircraft_id='01950000-0000-4000-b000-000000000001' and invited_email='pt-buyer@example.test'),
    'the buyer''s old share is gone';
  assert (select role from aircraft_share where aircraft_id='01950000-0000-4000-b000-000000000001' and invited_email='pt-seller@example.test') = 'viewer',
    'the old owner kept view access';
  assert (select revoked_at from record_room where id='01950000-0000-4000-c000-000000000001') is not null,
    'the record room was revoked by the owner change';
  assert (select status from pending_transfer where token_hash=repeat('01',32)) = 'claimed', 'the link is closed';
end $$;

-- A second claim fails.
set local role authenticated;
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000b","email":"pt-buyer@example.test"}';
do $$ begin
  perform claim_pending_transfer(repeat('01',32));
  raise exception 'the transfer was claimed twice';
exception when others then
  if sqlerrm not like '%already claimed%' then raise; end if;
end $$;

-- Cancel: the owner of N195PU leaves one and cancels it; the claim then fails and a new one can be left.
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000a","email":"pt-seller@example.test"}';
do $$ begin
  perform create_pending_transfer('01950000-0000-4000-b000-000000000002','pt-buyer@example.test',repeat('05',32),'none');
  assert cancel_pending_transfer('01950000-0000-4000-b000-000000000002'), 'the pending transfer was cancelled';
  assert not cancel_pending_transfer('01950000-0000-4000-b000-000000000002'), 'nothing is left to cancel';
end $$;
-- The old owner of N195PT can no longer cancel or leave transfers on it.
do $$ begin
  perform cancel_pending_transfer('01950000-0000-4000-b000-000000000001');
  raise exception 'a former owner cancelled a transfer';
exception when insufficient_privilege then null; end $$;
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000b","email":"pt-buyer@example.test"}';
do $$ begin
  perform claim_pending_transfer(repeat('05',32));
  raise exception 'a cancelled transfer was claimed';
exception when others then
  if sqlerrm not like '%cancelled%' then raise; end if;
end $$;

-- Expiry: a link past expires_at fails, and leaving a new one marks it expired.
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000a","email":"pt-seller@example.test"}';
do $$ begin
  perform create_pending_transfer('01950000-0000-4000-b000-000000000002','pt-buyer@example.test',repeat('06',32),'none');
end $$;
reset role;
update pending_transfer set created_at = now() - interval '15 days', expires_at = now() - interval '1 day'
 where token_hash = repeat('06',32);
set local role authenticated;
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000b","email":"pt-buyer@example.test"}';
do $$ begin
  perform claim_pending_transfer(repeat('06',32));
  raise exception 'an expired transfer was claimed';
exception when others then
  if sqlerrm not like '%expired%' then raise; end if;
end $$;
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000a","email":"pt-seller@example.test"}';
do $$ begin
  perform create_pending_transfer('01950000-0000-4000-b000-000000000002','pt-other@example.test',repeat('07',32),'none');
end $$;
reset role;
do $$ begin
  assert (select status from pending_transfer where token_hash = repeat('06',32)) = 'expired', 'the stale link was marked expired';
  assert (select owner_id from aircraft where id='01950000-0000-4000-b000-000000000002') = '01950000-0000-4000-a000-00000000000a',
    'N195PU never moved';
end $$;

-- Changed hands: the owner moves N195PU directly to the buyer; the pending link for pt-other then fails.
set local role authenticated;
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000a","email":"pt-seller@example.test"}';
do $$ begin perform transfer_aircraft('01950000-0000-4000-b000-000000000002','pt-buyer@example.test'); end $$;
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000c","email":"pt-other@example.test"}';
do $$ begin
  perform claim_pending_transfer(repeat('07',32));
  raise exception 'a transfer was claimed after the aircraft changed hands';
exception when others then
  if sqlerrm not like '%changed hands%' then raise; end if;
end $$;
-- The buyer, now owning N195PU, can leave a transfer although the seller's dead link (07) was still pending: it is
-- closed, not left to block them. An account whose email is unconfirmed cannot claim, even with the right address.
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000b","email":"pt-buyer@example.test"}';
do $$ begin
  perform create_pending_transfer('01950000-0000-4000-b000-000000000002','pt-unconfirmed@example.test',repeat('08',32),'none');
end $$;
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000d","email":"pt-unconfirmed@example.test"}';
do $$ begin
  perform claim_pending_transfer(repeat('08',32));
  raise exception 'an unconfirmed email claimed a transfer';
exception when insufficient_privilege then
  if sqlerrm not like '%different email%' then raise; end if;
end $$;
reset role;
do $$ begin
  assert (select status from pending_transfer where token_hash = repeat('07',32)) = 'cancelled',
    'the former owner''s pending link was closed';
  assert (select owner_id from aircraft where id='01950000-0000-4000-b000-000000000002') = '01950000-0000-4000-a000-00000000000b',
    'the unconfirmed account did not get N195PU';
end $$;
set local role authenticated;
-- 5 links a day per owner across all aircraft: the seller made 01 and 07 today; with three more closed ones today,
-- a sixth on a new aircraft is refused.
reset role;
insert into aircraft(id,owner_id,tail_number) values
 ('01950000-0000-4000-b000-000000000003','01950000-0000-4000-a000-00000000000a','N195PV');
insert into pending_transfer(aircraft_id,from_owner,buyer_email,token_hash,status,closed_at)
select '01950000-0000-4000-b000-000000000003','01950000-0000-4000-a000-00000000000a','x'||g||'@example.test',
       repeat(to_hex(160+g),32),'cancelled',now()
  from generate_series(1,3) g;
set local role authenticated;
set local request.jwt.claims = '{"sub":"01950000-0000-4000-a000-00000000000a","email":"pt-seller@example.test"}';
do $$ begin
  perform create_pending_transfer('01950000-0000-4000-b000-000000000003','pt-other@example.test',repeat('09',32),'none');
  raise exception 'a sixth transfer link in a day was accepted';
exception when others then
  if sqlerrm not like '%5 transfer links today%' then raise; end if;
end $$;
-- Anonymous callers cannot reach the functions at all.
reset role;
set local role anon;
do $$ begin
  perform claim_pending_transfer(repeat('07',32));
  raise exception 'anon reached claim_pending_transfer';
exception when insufficient_privilege then null; end $$;
reset role;

rollback;
