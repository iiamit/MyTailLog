-- Exercise 0231 against an isolated temporary table, never real credentials.
begin;
create temp table oidc_payloads (like public.oidc_payloads including all) on commit drop;
create temp table oauth_client (client_id text) on commit drop;
insert into oauth_client values ('synthetic-client');
insert into oidc_payloads(id,type,payload,expires_at)
select label, 'Grant', jsonb_build_object(
  'iat', floor(extract(epoch from now()))::bigint - 86400,
  'exp', floor(extract(epoch from now()))::bigint + 86400,
  'accountId', 'synthetic-account', 'clientId', 'synthetic-client',
  'openid', jsonb_build_object('scope', 'offline_access aircraft:read')
), now() + interval '1 day'
from unnest(array['valid','expired-grant-row','expired-grant-payload','consumed-token-row',
  'consumed-token-payload','wrong-client','wrong-account','missing-token','bad-iat',
  'bad-exp','expired-token-row','expired-token-payload','future-iat','no-offline',
  'already-longer','bad-token-exp','missing-client']) label;
insert into oidc_payloads(id,type,payload,grant_id,expires_at)
select id || '-token', 'RefreshToken', jsonb_build_object(
  'grantId',id,'accountId','synthetic-account','clientId','synthetic-client',
  'scope','offline_access aircraft:read','exp',floor(extract(epoch from now()))::bigint + 86400
), id, now() + interval '1 day'
from oidc_payloads where type='Grant' and id<>'missing-token';
update oidc_payloads set expires_at=now()-interval '1 second' where id in ('expired-grant-row','expired-token-row-token');
update oidc_payloads set payload=jsonb_set(payload,'{exp}',to_jsonb(floor(extract(epoch from now()))::bigint-1))
  where id in ('expired-grant-payload','expired-token-payload-token');
update oidc_payloads set consumed_at=now() where id='consumed-token-row-token';
update oidc_payloads set payload=payload || jsonb_build_object('consumed',extract(epoch from now())) where id='consumed-token-payload-token';
update oidc_payloads set payload=jsonb_set(payload,'{clientId}','"other-client"') where id='wrong-client-token';
update oidc_payloads set payload=jsonb_set(payload,'{accountId}','"other-account"') where id='wrong-account-token';
update oidc_payloads set payload=jsonb_set(payload,'{iat}','"not-a-number"') where id='bad-iat';
update oidc_payloads set payload=jsonb_set(payload,'{exp}','999999999999999999999999999') where id in ('bad-exp','bad-token-exp-token');
update oidc_payloads set payload=jsonb_set(payload,'{iat}',to_jsonb(floor(extract(epoch from now()))::bigint+86400)) where id='future-iat';
update oidc_payloads set payload=jsonb_set(payload,'{scope}','"aircraft:read"') where id='no-offline-token';
update oidc_payloads set payload=jsonb_set(payload,'{clientId}','"deleted-client"') where id in ('missing-client','missing-client-token');
update oidc_payloads set payload=jsonb_set(payload,'{exp}',to_jsonb(floor(extract(epoch from now()))::bigint+400*86400)),
  expires_at=now()+interval '400 days' where id='already-longer';
create temp table before_grant_lifetime as table oidc_payloads;
\ir ../migrations/0231_oauth_offline_grant_lifetime.sql
do $$ begin
  if (select count(*) from oidc_payloads a join before_grant_lifetime b using(id,type)
    where a is distinct from b) <> 1 then raise exception 'Only one valid grant should change'; end if;
  if not exists(select 1 from oidc_payloads a join before_grant_lifetime b using(id,type)
    where a.id='valid' and a.type='Grant'
      and (a.payload->>'exp')::bigint=(b.payload->>'iat')::bigint+31536000
      and a.expires_at=to_timestamp((a.payload->>'exp')::bigint)
      and a.payload-'exp'=b.payload-'exp') then raise exception 'Valid grant expiry mismatch'; end if;
end $$;
create temp table after_grant_lifetime as table oidc_payloads;
\ir ../migrations/0231_oauth_offline_grant_lifetime.sql
do $$ begin
  if exists(select 1 from oidc_payloads a join after_grant_lifetime b using(id,type)
    where a is distinct from b) then raise exception 'Migration must be idempotent'; end if;
end $$;
rollback;
