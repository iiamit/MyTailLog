-- ===========================================================================
-- 0127 — Validate hours_reading_api_client_chk (added NOT VALID in 0123).
--
-- A separate migration so the scan runs in its own transaction: VALIDATE
-- CONSTRAINT takes SHARE UPDATE EXCLUSIVE, so reads and writes to hours_reading
-- carry on while existing rows are checked. No row had source 'api' before
-- 0123, so this cannot fail.
-- ===========================================================================

alter table hours_reading validate constraint hours_reading_api_client_chk;
