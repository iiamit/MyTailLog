-- ===========================================================================
-- 0152 — Validate reminder_log_kind_check (added NOT VALID in 0151).
--
-- A separate migration so the scan runs in its own transaction: VALIDATE
-- CONSTRAINT takes SHARE UPDATE EXCLUSIVE, so the daily reminder job and the
-- inbox keep writing to reminder_log while existing rows are checked. 0151 only
-- widened the list of kinds, so every existing row already passes.
-- ===========================================================================

alter table reminder_log validate constraint reminder_log_kind_check;
