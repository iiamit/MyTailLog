-- Preserve live confidential offline refresh tokens until their existing consent
-- ends. Never revive expired, consumed, revoked, missing or mismatched grants.
-- Preflight: run these CTEs followed by `select count(*) from eligible;`.
with live as (
  select r.id,
    least(extract(epoch from g.expires_at)::bigint,
      case when jsonb_typeof(g.payload->'exp') = 'number' and g.payload->>'exp' ~ '^[0-9]{1,10}$'
        then (g.payload->>'exp')::bigint else 0 end,
      case when jsonb_typeof(g.payload->'iat') = 'number' and g.payload->>'iat' ~ '^[0-9]{1,10}$'
        then (g.payload->>'iat')::bigint + 31536000 else 0 end) as new_exp,
    case when jsonb_typeof(r.payload->'exp') = 'number' and r.payload->>'exp' ~ '^[0-9]{1,10}$'
      then (r.payload->>'exp')::bigint else 0 end as old_exp, r.expires_at as old_row_exp
  from oidc_payloads r
  join oidc_payloads g on g.type = 'Grant' and g.id = r.grant_id
    and r.payload->>'grantId' = g.id
    and r.payload->>'accountId' = g.payload->>'accountId'
    and r.payload->>'clientId' = g.payload->>'clientId'
  join oauth_client c on c.client_id = r.payload->>'clientId' and c.is_confidential
  where r.type = 'RefreshToken'
    and r.expires_at > now() and g.expires_at > now()
    and r.consumed_at is null and g.consumed_at is null
    and r.payload->>'consumed' is null and g.payload->>'consumed' is null
    and r.payload->>'scope' ~ '(^|\s)offline_access(\s|$)'
    and (exists (select 1 from oauth_account_grant a
      where a.account_id::text = r.payload->>'accountId' and a.client_id = c.client_id and a.revoked_at is null)
      or exists (select 1 from oauth_aircraft_grant a
      where a.account_id::text = r.payload->>'accountId' and a.client_id = c.client_id and a.revoked_at is null))
), eligible as (
  select id, new_exp from live
  where old_exp > extract(epoch from now()) and new_exp > old_exp
    and to_timestamp(new_exp) > old_row_exp
)
update oidc_payloads r
set payload = jsonb_set(r.payload, '{exp}', to_jsonb(e.new_exp)),
    expires_at = to_timestamp(e.new_exp)
from eligible e where r.type = 'RefreshToken' and r.id = e.id;
