begin;
insert into auth.users(id,email) values ('00000000-0000-4000-8000-000000000234','ai-consent@test.invalid');
do $$ begin
 if exists(select 1 from ai_consent_exemption where user_id='00000000-0000-4000-8000-000000000234') then raise exception 'New account incorrectly exempt'; end if;
 if not exists(select 1 from ai_consent_exemption where user_id='00000000-0000-4000-8000-000000000233') then raise exception 'Existing account not exempt'; end if;
 if exists(select 1 from ai_consent where user_id='00000000-0000-4000-8000-000000000233') then raise exception 'Exemption fabricated consent'; end if;
 if has_table_privilege('authenticated','public.ai_consent','INSERT') or has_table_privilege('authenticated','public.ai_consent_exemption','INSERT') then raise exception 'Client can forge consent or exemption'; end if;
 if has_function_privilege('authenticated','public.set_ai_consent(uuid,text,boolean)','EXECUTE') then raise exception 'Client can consent for another account'; end if;
end $$;
set local role service_role;
select set_ai_consent('00000000-0000-4000-8000-000000000234','2026-12-04',true);
reset role;
do $$ begin
 if (select count(*) from ai_consent where user_id='00000000-0000-4000-8000-000000000234' and revoked_at is null)<>2 then raise exception 'Both provider grants required'; end if;
end $$;
insert into ai_consent_exemption(user_id) values ('00000000-0000-4000-8000-000000000234');
set local role service_role;
select set_ai_consent('00000000-0000-4000-8000-000000000234','2026-12-04',false);
reset role;
do $$ begin
 if exists(select 1 from ai_consent_exemption where user_id='00000000-0000-4000-8000-000000000234') or
 exists(select 1 from ai_consent where user_id='00000000-0000-4000-8000-000000000234' and revoked_at is null)
 then raise exception 'Revocation left permission active'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000233',true);
do $$ begin
 if exists(select 1 from ai_consent where user_id='00000000-0000-4000-8000-000000000234') then raise exception 'Other account grants leaked'; end if;
end $$;
reset role;

-- A new editor of an exempt owner's aircraft must not charge a read to that owner.
insert into aircraft(id,owner_id,tail_number) values ('a0000000-0000-4000-8000-000000000234','00000000-0000-4000-8000-000000000233','N234AI');
insert into aircraft_share(aircraft_id,invited_email,role,invited_by) values ('a0000000-0000-4000-8000-000000000234','ai-consent@test.invalid','editor','00000000-0000-4000-8000-000000000233');
insert into logbook(id,aircraft_id,type) values ('b0000000-0000-4000-8000-000000000234','a0000000-0000-4000-8000-000000000234','engine');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000234',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000234","email":"ai-consent@test.invalid","role":"authenticated"}',true);
insert into page(id,aircraft_id,logbook_id,storage_path,extraction_status,queued_by)
values ('c0000000-0000-4000-8000-000000000235','a0000000-0000-4000-8000-000000000234','b0000000-0000-4000-8000-000000000234','a0000000-0000-4000-8000-000000000234/pages/forged.jpg','queued','00000000-0000-4000-8000-000000000233');
insert into page(id,aircraft_id,logbook_id,storage_path,extraction_status)
values ('c0000000-0000-4000-8000-000000000236','a0000000-0000-4000-8000-000000000234','b0000000-0000-4000-8000-000000000234','a0000000-0000-4000-8000-000000000234/pages/unattributed.jpg','queued');
insert into page(id,aircraft_id,logbook_id,storage_path,extraction_status,queued_by)
values ('c0000000-0000-4000-8000-000000000234','a0000000-0000-4000-8000-000000000234','b0000000-0000-4000-8000-000000000234','a0000000-0000-4000-8000-000000000234/pages/real.jpg','queued','00000000-0000-4000-8000-000000000234');
do $$ begin
 if (select count(*) from page where aircraft_id='a0000000-0000-4000-8000-000000000234' and queued_by='00000000-0000-4000-8000-000000000234')<>3 then raise exception 'Server did not derive the requesting editor'; end if;
 update page set queued_by='00000000-0000-4000-8000-000000000233' where id='c0000000-0000-4000-8000-000000000234';
 if exists(select 1 from page where id='c0000000-0000-4000-8000-000000000234' and queued_by is distinct from auth.uid()) then raise exception 'An editor retargeted a queued read'; end if;
 update page set queued_by=null where id='c0000000-0000-4000-8000-000000000234';
 if exists(select 1 from page where id='c0000000-0000-4000-8000-000000000234' and queued_by is distinct from auth.uid()) then raise exception 'An editor cleared the reader'; end if;
 -- The already-deployed synchronous reader transitions a pending page without actor metadata.
 update page set extraction_status='pending',queued_by=null where id='c0000000-0000-4000-8000-000000000234';
 update page set extraction_status='processing' where id='c0000000-0000-4000-8000-000000000234';
 if exists(select 1 from page where id='c0000000-0000-4000-8000-000000000234' and queued_by is distinct from auth.uid()) then raise exception 'Legacy synchronous reader was not attributed'; end if;
end $$;
reset role;
set local role service_role;
update page set extraction_status='processing' where id='c0000000-0000-4000-8000-000000000234';
do $$ begin
 if not exists(select 1 from page where id='c0000000-0000-4000-8000-000000000234' and queued_by='00000000-0000-4000-8000-000000000234') then raise exception 'Worker lost original requester'; end if;
end $$;
reset role;
rollback;
