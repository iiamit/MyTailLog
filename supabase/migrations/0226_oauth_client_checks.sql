-- ===========================================================================
-- OAuth client rules enforced in the database (PEN-06).
--
-- Developers register clients themselves, and the oauth_client insert/update
-- policies (0033) only check owner_id, so a direct PostgREST write skipped the
-- portal's redirect-URI validation. These CHECKs hold for every writer:
--
--   redirect_uris  1 to 10 entries, each either https://<host>[/path] or a
--                  loopback http://localhost | 127.0.0.1 | [::1][:port][/path].
--                  No fragment, no user:password@ in the authority, no
--                  whitespace or control characters. So javascript:, data:,
--                  custom schemes and plain http to a real host are refused.
--   name           1 to 80 printable ASCII characters (so a Cyrillic or other
--                  look-alike letter can't spell MyTailLog), and nothing
--                  that reads as "MyTailLog" once case, spacing, punctuation and
--                  the usual i/l/1/0 swaps are ignored: a third-party app can't
--                  pose as ours on the consent screen.
--
-- NOT VALID: rows written before this migration are not re-checked (so the
-- migration can't fail on an existing client), but every new insert and every
-- update must pass, including a secret rotation or scope change on an older
-- client that breaks a rule (the portal says so: SQLSTATE 23514). Count those
-- before applying, and VALIDATE CONSTRAINT once existing clients are reviewed:
--   select count(*) from oauth_client
--    where not oauth_redirect_uris_ok(redirect_uris) or not oauth_client_name_ok(name);
-- ===========================================================================

create or replace function oauth_redirect_uri_ok(uri text)
returns boolean
language sql
immutable
parallel safe
set search_path = pg_catalog
as $$
  select uri is not null
    and length(uri) <= 2000
    and uri !~ '[[:space:][:cntrl:]#]'
    and (
      uri ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?([/?].*)?$'
      or uri ~ '^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?([/?].*)?$'
    );
$$;

create or replace function oauth_redirect_uris_ok(uris text[])
returns boolean
language sql
immutable
parallel safe
set search_path = pg_catalog, public
as $$
  select coalesce(cardinality(uris), 0) between 1 and 10
    and not exists (select 1 from unnest(uris) u where not public.oauth_redirect_uri_ok(u));
$$;

create or replace function oauth_client_name_ok(name text)
returns boolean
language sql
immutable
parallel safe
set search_path = pg_catalog
as $$
  select name is not null
    and length(btrim(name)) between 1 and 80
    and name ~ '^[ -~]+$'
    and translate(regexp_replace(lower(name), '[^a-z0-9|!]', '', 'g'), 'i1|!0', 'llllo') !~ 'mytalllog';
$$;

alter table oauth_client drop constraint if exists oauth_client_redirect_uris_check;
alter table oauth_client add constraint oauth_client_redirect_uris_check
  check (oauth_redirect_uris_ok(redirect_uris)) not valid;

alter table oauth_client drop constraint if exists oauth_client_name_check;
alter table oauth_client add constraint oauth_client_name_check
  check (oauth_client_name_ok(name)) not valid;

revoke all on function oauth_redirect_uri_ok(text) from public, anon;
revoke all on function oauth_redirect_uris_ok(text[]) from public, anon;
revoke all on function oauth_client_name_ok(text) from public, anon;
grant execute on function oauth_redirect_uri_ok(text), oauth_redirect_uris_ok(text[]), oauth_client_name_ok(text)
  to authenticated, service_role;
