begin;
alter table auth.users add column if not exists deleted_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;
create temp table oidc_payloads (like public.oidc_payloads including all) on commit drop;
create temp table oauth_client (client_id text,is_confidential boolean,redirect_uris text[]) on commit drop;
create temp table oauth_account_grant (account_id uuid,client_id text,revoked_at timestamptz,created_at timestamptz) on commit drop;
create temp table oauth_aircraft_grant (like oauth_account_grant) on commit drop;
insert into oauth_client values('22076a1a073344f19d0281e84bb8a657',true,array['https://myflightbook.com/logbook/mvc/oAuth/MyTailLogRedir']);
create temp table repair_cases as
select label,gen_random_uuid() as account_id from unnest(array['valid','revoked','recreated-consent','consumed',
  'deleted-account','banned-account','rotated','consumed-payload','grant-consumed','expanded-scope','expired-year','wrong-client','wrong-account','newer-grant','extra-token','bad-iat','bad-exp','wrong-ttl','missing-grant']) label;
insert into auth.users(id,email) select account_id,account_id::text||'@test.invalid' from repair_cases;
insert into oidc_payloads(id,type,payload,expires_at)
select label,'Grant',jsonb_build_object('iat',floor(extract(epoch from now()))::bigint-30*86400,
  'exp',floor(extract(epoch from now()))::bigint-16*86400,'accountId',account_id,
  'clientId','22076a1a073344f19d0281e84bb8a657','openid',jsonb_build_object('scope','offline_access aircraft:read')),to_timestamp(floor(extract(epoch from now()))::bigint-16*86400)
from repair_cases;
insert into oauth_account_grant select account_id,'22076a1a073344f19d0281e84bb8a657',null,now()-interval '31 days' from repair_cases;
insert into oidc_payloads(id,type,payload,grant_id,expires_at)
select id||'-token','RefreshToken',payload||jsonb_build_object('scope','offline_access aircraft:read','grantId',id,'rotations',0,'iiat',payload->'iat'),id,expires_at from oidc_payloads;
update oauth_account_grant set revoked_at=now() where account_id=(select account_id from repair_cases where label='revoked');
update oauth_account_grant set created_at=now() where account_id=(select account_id from repair_cases where label='recreated-consent');
update oidc_payloads set consumed_at=now() where id='consumed-token';
update auth.users set deleted_at=now() where id=(select account_id from repair_cases where label='deleted-account');
update auth.users set banned_until=now()+interval '1 day' where id=(select account_id from repair_cases where label='banned-account');
update oidc_payloads set payload=payload||jsonb_build_object('rotations',1) where id='rotated-token';
update oidc_payloads set payload=payload||jsonb_build_object('consumed',1) where id='consumed-payload-token';
update oidc_payloads set consumed_at=now() where id='grant-consumed';
update oidc_payloads set payload=jsonb_set(payload,'{scope}','"offline_access aircraft:read hours:write"') where id='expanded-scope-token';
update oidc_payloads set payload=payload||jsonb_build_object('iat',floor(extract(epoch from now()))::bigint-400*86400,
  'exp',floor(extract(epoch from now()))::bigint-386*86400,'iiat',floor(extract(epoch from now()))::bigint-400*86400),expires_at=to_timestamp(floor(extract(epoch from now()))::bigint-386*86400)
  where id in ('expired-year','expired-year-token');
update oidc_payloads set payload=jsonb_set(payload,'{clientId}','"other-client"') where id='wrong-client-token';
update oidc_payloads set payload=jsonb_set(payload,'{accountId}','"other-account"') where id='wrong-account-token';
insert into oidc_payloads select 'replacement','Grant',payload||jsonb_build_object('iat',floor(extract(epoch from now()))::bigint),null,null,null,expires_at,null from oidc_payloads where id='newer-grant';
insert into oidc_payloads select 'extra-token-other',type,payload,grant_id,null,null,expires_at,null from oidc_payloads where id='extra-token-token';
update oidc_payloads set payload=jsonb_set(payload,'{iat}','"invalid"') where id='bad-iat';
update oidc_payloads set payload=jsonb_set(payload,'{exp}','999999999999999999999999') where id='bad-exp-token';
update oidc_payloads set payload=jsonb_set(payload,'{exp}',to_jsonb((payload->>'exp')::bigint-1)) where id='wrong-ttl';
delete from oidc_payloads where id='missing-grant';
create temp table before_repair as table oidc_payloads;
\ir ../migrations/0233_oauth_legacy_mfb_expiry_correction.sql
do $$ begin
  if (select count(*) from oidc_payloads a join before_repair b using(id,type) where a is distinct from b)<>2
    then raise exception 'Only the intact valid pair may be corrected'; end if;
  if (select count(*) from oidc_payloads where id in ('valid','valid-token') and expires_at>now()
    and (payload->>'exp')::bigint=(select (payload->>'iat')::bigint+31536000 from before_repair where id='valid'))<>2
    then raise exception 'Corrected pair must expire one year from original consent'; end if;
  if exists(select 1 from oidc_payloads a join before_repair b using(id,type)
    where a.payload-'exp' is distinct from b.payload-'exp' or a.consumed_at is distinct from b.consumed_at)
    then raise exception 'Repair must preserve identities, scope and consumption'; end if;
end $$;
create temp table after_repair as table oidc_payloads;
\ir ../migrations/0233_oauth_legacy_mfb_expiry_correction.sql
do $$ begin
  if exists(select 1 from oidc_payloads a join after_repair b using(id,type) where a is distinct from b)
    then raise exception 'Repair must be idempotent'; end if;
end $$;
rollback;
