-- Transfer to a buyer (F24, GRO-02). The record room's buyer line says the owner can transfer the index to the
-- buyer once the buyer has a free account. This pins down that behaviour of transfer_aircraft (0015): an email
-- with no MyTailLog account is refused, and an existing account receives the aircraft. A buyer with no account gets
-- a pending transfer they claim after signing up instead (0195, pending-transfer.sql). Rolls back.
begin;
insert into auth.users(id,email) values
 ('01520000-0000-4000-a000-00000000000a','tb-seller@example.test'),
 ('01520000-0000-4000-a000-00000000000b','tb-buyer@example.test')
on conflict (id) do nothing;
insert into aircraft(id,owner_id,tail_number) values
 ('01520000-0000-4000-b000-000000000001','01520000-0000-4000-a000-00000000000a','N152TB');

set local role authenticated;
set local request.jwt.claims = '{"sub":"01520000-0000-4000-a000-00000000000a","email":"tb-seller@example.test"}';
do $$ begin
  perform transfer_aircraft('01520000-0000-4000-b000-000000000001', 'no-account-yet@example.test');
  raise exception 'transferred to an email with no account';
exception when others then
  if sqlerrm not like 'No MyTailLog account%' then raise; end if;
end $$;
do $$ begin
  perform transfer_aircraft('01520000-0000-4000-b000-000000000001', 'tb-buyer@example.test');
end $$;
reset role;
do $$ begin
  assert (select owner_id from aircraft where id = '01520000-0000-4000-b000-000000000001') = '01520000-0000-4000-a000-00000000000b',
    'the buyer with an account does not own the aircraft';
end $$;

rollback;
