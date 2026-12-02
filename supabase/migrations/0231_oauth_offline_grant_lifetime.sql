-- Preserve currently valid offline connections when the provider moves to a
-- one-year absolute grant lifetime. Expired/revoked grants require new consent.
-- Preflight: run both CTEs below through their closing parenthesis, followed by:
--   select count(*) from eligible;
-- Only expiry metadata changes; refresh tokens and consent scopes are untouched.
with grants as (
  select g.*,
    case when jsonb_typeof(g.payload->'iat') = 'number'
      and g.payload->>'iat' ~ '^[0-9]{1,10}$'
      then (g.payload->>'iat')::bigint end as issued,
    case when jsonb_typeof(g.payload->'exp') = 'number'
      and g.payload->>'exp' ~ '^[0-9]{1,10}$'
      then (g.payload->>'exp')::bigint end as expiry
  from oidc_payloads g where g.type = 'Grant'
), eligible as (
  select g.id, g.issued + 31536000 as new_exp
  from grants g
  where g.consumed_at is null
    and g.expires_at > now()
    and g.payload->>'consumed' is null
    and g.issued between 1 and floor(extract(epoch from now()))
    and g.expiry > extract(epoch from now())
    and g.issued + 31536000 > g.expiry
    and to_timestamp(g.issued + 31536000) > g.expires_at
    and exists (select 1 from oauth_client c where c.client_id = g.payload->>'clientId')
    and exists (
      select 1 from oidc_payloads r
      where r.type = 'RefreshToken' and r.grant_id = g.id
        and r.payload->>'grantId' = g.id
        and r.payload->>'accountId' = g.payload->>'accountId'
        and r.payload->>'clientId' = g.payload->>'clientId'
        and r.payload->>'scope' ~ '(^|\s)offline_access(\s|$)'
        and r.expires_at > now() and r.consumed_at is null
        and r.payload->>'consumed' is null
        and case when jsonb_typeof(r.payload->'exp') = 'number'
          and r.payload->>'exp' ~ '^[0-9]{1,10}$'
          then (r.payload->>'exp')::bigint > extract(epoch from now())
          else false end
    )
)
update oidc_payloads g
set payload = jsonb_set(g.payload, '{exp}', to_jsonb(e.new_exp)),
    expires_at = to_timestamp(e.new_exp)
from eligible e where g.type = 'Grant' and g.id = e.id;
