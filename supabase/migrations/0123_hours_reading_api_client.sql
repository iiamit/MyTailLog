-- ===========================================================================
-- 0123 — Third-party hours:write readings name the app that sent them.
--
-- POST /api/v1/aircraft/{id}/hours stored every OAuth client's reading as
-- source 'myflightbook' and upserted on (aircraft_id, source, external_ref),
-- the key MyFlightBook sync uses with its sequential flight ids. Any granted
-- app could overwrite a real MyFlightBook reading by sending its flight id,
-- and owners saw third-party readings labelled MyFlightBook. From here the API
-- writes source 'api' with the client id recorded here, and namespaces
-- external_ref by client id, so the existing unique key is scoped per client.
-- Provenance only: no foreign key, so the reading keeps its origin when the
-- app is deleted.
-- ===========================================================================

alter table hours_reading add column if not exists oauth_client_id text;

-- Added NOT VALID so this migration holds ACCESS EXCLUSIVE only for the
-- catalog change, not a full-table scan; new and updated rows are checked from
-- here. 0127 validates the existing rows in its own transaction under SHARE
-- UPDATE EXCLUSIVE, which doesn't block MyFlightBook sync, OAuth pushes or
-- meter reads. external_ref is required for an api row: a NULL would pass the
-- prefix comparison.
alter table hours_reading add constraint hours_reading_api_client_chk
  check (source <> 'api' or (oauth_client_id is not null and external_ref is not null
         and left(external_ref, length(oauth_client_id) + 1) = oauth_client_id || ':'))
  not valid;

comment on column hours_reading.oauth_client_id is
  'OAuth client that wrote this reading through POST /api/v1/aircraft/{id}/hours (source = api); external_ref is "<client_id>:<caller ref>".';
