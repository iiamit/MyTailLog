-- ===========================================================================
-- 0121 — document.mime_type guard (SEC-03, stored XSS).
--
-- document.mime_type had no constraint, and the document_write policy let any
-- owner or editor PATCH it straight through PostgREST (for example to
-- image/svg+xml), which the serving routes then trusted. The routes now take
-- the type from the bytes (lib/userFile.ts); this closes the database side:
--
--  1. Existing values are normalized: the four allowed types are lowercased,
--     anything else becomes null (the stored bytes decide how a file is served,
--     so null loses nothing). The counts are reported as NOTICEs. Each
--     touched row goes through the usual triggers (updated_at, change_log), so
--     a client holding an older compare-and-set base for one of those
--     documents gets one conflict on its next edit and re-bases.
--  2. A CHECK allows only null, application/pdf, image/jpeg, image/png and
--     image/webp, the same list the upload route and the inbox accept.
--  3. Upload metadata (storage_path, mime_type, size_bytes, file_name) and the
--     row's identity can no longer be updated by API roles. Edits go through
--     write_record (security invoker), which only ever patches the columns
--     granted below. Inserts are unchanged (the CHECK and 0106 still apply).
-- ===========================================================================

do $$
declare lowered int; cleared int;
begin
  update document set mime_type = lower(btrim(split_part(mime_type, ';', 1)))
   where mime_type is not null
     and lower(btrim(split_part(mime_type, ';', 1))) in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')
     and mime_type <> lower(btrim(split_part(mime_type, ';', 1)));
  get diagnostics lowered = row_count;
  update document set mime_type = null
   where mime_type is not null
     and mime_type not in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp');
  get diagnostics cleared = row_count;
  raise notice '0121 document.mime_type: % normalized, % cleared to null', lowered, cleared;
end $$;

-- One validating ADD CONSTRAINT: document holds one row per uploaded file, so
-- the scan under the ACCESS EXCLUSIVE lock is short. (NOT VALID followed by
-- VALIDATE in the same transaction would hold the same lock and gain nothing.)
alter table document add constraint document_mime_allowed
  check (mime_type is null or mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp'));

revoke update on document from anon, authenticated;
grant update (type, title, document_date, reference, notes, log_entry_id,
              track_expiry, expires_on, renews_every_months, remind_lead_days)
  on document to authenticated;
