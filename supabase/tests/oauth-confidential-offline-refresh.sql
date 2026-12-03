-- Synthetic credentials only; shadow production tables and roll everything back.
begin;
create temp table oidc_payloads (like public.oidc_payloads including all) on commit drop;
create temp table oauth_client (client_id text, is_confidential boolean) on commit drop;
create temp table oauth_account_grant (account_id text, client_id text, revoked_at timestamptz) on commit drop;
create temp table oauth_aircraft_grant (account_id text, client_id text, revoked_at timestamptz) on commit drop;
insert into oauth_client values ('confidential',true),('public',false);
insert into oidc_payloads(id,type,payload,expires_at)
select label, 'Grant', jsonb_build_object('iat',floor(extract(epoch from now()))::bigint-86400,
  'exp',floor(extract(epoch from now()))::bigint+30*86400,
  'accountId',label,'clientId','confidential'), now()+interval '30 days'
from unnest(array['account-valid','aircraft-valid','expired-grant-row','expired-grant-payload',
  'expired-token-row','expired-token-payload','consumed-row','consumed-payload','grant-consumed',
  'wrong-account','wrong-client','wrong-grant','public-client','no-offline','no-consent',
  'revoked-consent','bad-grant-exp','bad-grant-iat','bad-token-exp','missing-grant']) label;
insert into oauth_account_grant select payload->>'accountId','confidential',null from oidc_payloads
where id not in ('aircraft-valid','no-consent');
insert into oauth_aircraft_grant values('aircraft-valid','confidential',null);
insert into oidc_payloads(id,type,payload,grant_id,expires_at)
select id||'-token','RefreshToken',jsonb_build_object('grantId',id,'accountId',id,
  'clientId','confidential','scope','offline_access aircraft:read','exp',floor(extract(epoch from now()))::bigint+86400),
  id,now()+interval '1 day' from oidc_payloads where type='Grant';
update oidc_payloads set expires_at=now()-interval '1 second' where id in ('expired-grant-row','expired-token-row-token');
update oidc_payloads set payload=jsonb_set(payload,'{exp}',to_jsonb(floor(extract(epoch from now()))::bigint-1))
  where id in ('expired-grant-payload','expired-token-payload-token');
update oidc_payloads set consumed_at=now() where id='consumed-row-token';
update oidc_payloads set payload=payload||jsonb_build_object('consumed',1) where id in ('consumed-payload-token','grant-consumed');
update oidc_payloads set payload=jsonb_set(payload,'{accountId}','"other"') where id='wrong-account-token';
update oidc_payloads set payload=jsonb_set(payload,'{clientId}','"public"') where id in ('wrong-client-token','public-client','public-client-token');
update oidc_payloads set payload=jsonb_set(payload,'{grantId}','"other"') where id='wrong-grant-token';
update oidc_payloads set payload=jsonb_set(payload,'{scope}','"aircraft:read"') where id='no-offline-token';
update oauth_account_grant set revoked_at=now() where account_id='revoked-consent';
update oidc_payloads set payload=jsonb_set(payload,'{exp}','"invalid"') where id='bad-grant-exp';
update oidc_payloads set payload=jsonb_set(payload,'{iat}','999999999999999999999999') where id='bad-grant-iat';
update oidc_payloads set payload=jsonb_set(payload,'{exp}','999999999999999999999999') where id='bad-token-exp-token';
delete from oidc_payloads where type='Grant' and id='missing-grant';
create temp table before_refresh_lifetime as table oidc_payloads;
\ir ../migrations/0232_oauth_confidential_offline_refresh.sql
do $$ begin
  if (select count(*) from oidc_payloads a join before_refresh_lifetime b using(id,type)
    where a is distinct from b) <> 2 then raise exception 'Only two eligible tokens may change'; end if;
  if (select count(*) from oidc_payloads r join oidc_payloads g on g.type='Grant' and g.id=r.grant_id
    where r.id in ('account-valid-token','aircraft-valid-token') and r.type='RefreshToken'
      and r.payload->>'exp'=g.payload->>'exp' and r.expires_at=to_timestamp((r.payload->>'exp')::bigint)) <> 2
    then raise exception 'Eligible refreshes must end at grant expiry'; end if;
  if exists(select 1 from oidc_payloads a join before_refresh_lifetime b using(id,type)
    where a.payload-'exp' is distinct from b.payload-'exp' or a.consumed_at is distinct from b.consumed_at)
    then raise exception 'Token identity, scope, consumption must remain unchanged'; end if;
end $$;
create temp table after_refresh_lifetime as table oidc_payloads;
\ir ../migrations/0232_oauth_confidential_offline_refresh.sql
do $$ begin
  if exists(select 1 from oidc_payloads a join after_refresh_lifetime b using(id,type) where a is distinct from b)
    then raise exception 'Migration must be idempotent'; end if;
end $$;
rollback;
