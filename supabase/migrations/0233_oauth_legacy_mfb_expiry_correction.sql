-- One-time correction of the legacy 14-day MFB consent configuration. This is
-- not a runtime expiry bypass: only the newest intact, unspent original pair
-- under continuing resource consent is corrected, within its original year.
-- Preflight: run the CTEs through eligible followed by `select count(*) from eligible;`.
-- Do not run simultaneously with consent revocation/token exchange.
do $repair$
begin
lock table oidc_payloads, oauth_account_grant, oauth_aircraft_grant in share row exclusive mode;
with parsed as materialized (
  select p.*,
    case when jsonb_typeof(payload->'iat')='number' and payload->>'iat' ~ '^[0-9]{1,10}$' then (payload->>'iat')::bigint end as issued,
    case when jsonb_typeof(payload->'exp')='number' and payload->>'exp' ~ '^[0-9]{1,10}$' then (payload->>'exp')::bigint end as expiry
  from oidc_payloads p where type in ('Grant','RefreshToken')
), candidates as (
  select r.id as token_id,g.id as grant_id,
    g.issued+31536000 as new_exp
  from parsed r
  join parsed g on g.type='Grant' and g.id=r.grant_id
    and r.payload->>'grantId'=g.id
    and r.payload->>'accountId'=g.payload->>'accountId'
    and r.payload->>'clientId'=g.payload->>'clientId'
  join oauth_client c on c.client_id=r.payload->>'clientId'
    and c.client_id='22076a1a073344f19d0281e84bb8a657' and c.is_confidential
    and 'https://myflightbook.com/logbook/mvc/oAuth/MyTailLogRedir'=any(c.redirect_uris)
  join auth.users u on u.id::text=r.payload->>'accountId'
    and to_jsonb(u)->>'deleted_at' is null
    and (to_jsonb(u)->>'banned_until' is null or (to_jsonb(u)->>'banned_until')::timestamptz<=now())
  where r.type='RefreshToken'
    and r.consumed_at is null and g.consumed_at is null
    and r.payload->>'consumed' is null and g.payload->>'consumed' is null
    and r.payload->>'rotations'='0' and r.payload->>'iiat'=r.payload->>'iat'
    and r.payload->>'scope' ~ '(^|\s)offline_access(\s|$)'
    and regexp_split_to_array(trim(r.payload->>'scope'),'\s+')
      <@ regexp_split_to_array(trim(g.payload#>>'{openid,scope}'),'\s+')
    and r.expires_at<=now() and g.expires_at<=now()
    and jsonb_typeof(g.payload->'iat')='number' and g.payload->>'iat' ~ '^[0-9]{1,10}$'
    and jsonb_typeof(g.payload->'exp')='number' and g.payload->>'exp' ~ '^[0-9]{1,10}$'
    and jsonb_typeof(r.payload->'iat')='number' and r.payload->>'iat' ~ '^[0-9]{1,10}$'
    and jsonb_typeof(r.payload->'exp')='number' and r.payload->>'exp' ~ '^[0-9]{1,10}$'
    and g.expiry-g.issued=1209600
    and r.expiry-r.issued=1209600
    and abs(extract(epoch from g.expires_at)-g.expiry)<1
    and abs(extract(epoch from r.expires_at)-r.expiry)<1
    and r.issued >= g.issued
    and g.issued+31536000 > extract(epoch from now())
    and (exists(select 1 from oauth_account_grant a
      where a.account_id=u.id and a.client_id=c.client_id and a.revoked_at is null and a.created_at<=to_timestamp(r.issued+1))
      or exists(select 1 from oauth_aircraft_grant a
      where a.account_id=u.id and a.client_id=c.client_id and a.revoked_at is null and a.created_at<=to_timestamp(r.issued+1)))
    and not exists(select 1 from parsed newer
      where newer.type='Grant' and newer.id<>g.id
        and newer.payload->>'accountId'=g.payload->>'accountId'
        and newer.payload->>'clientId'=g.payload->>'clientId'
        and (newer.issued is null or newer.issued >= g.issued))
    and not exists(select 1 from oidc_payloads other
      where other.type='RefreshToken' and other.grant_id=g.id and other.id<>r.id)
), eligible as (select * from candidates)
update oidc_payloads p
set payload=jsonb_set(p.payload,'{exp}',to_jsonb(e.new_exp)),expires_at=to_timestamp(e.new_exp)
from eligible e where (p.type='Grant' and p.id=e.grant_id) or (p.type='RefreshToken' and p.id=e.token_id);

end;
$repair$;
