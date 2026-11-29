-- ===========================================================================
-- 0130 — Indexes: the account pull's owner scope, and unindexed references.
--
-- change_log (owner_id, seq): the account pull (lib/sync/pull.ts) asks for
--   `seq > cursor and (aircraft_id is null or owner_id = me or aircraft_id in
--   (...)) order by seq`. The planner already answers it with a BitmapOr of
--   one index scan per branch; 0054's (owner_id) index served the owner branch
--   but could not use the cursor. With (owner_id, seq) that branch is a range
--   that starts at the cursor, which is what an incremental pull needs. It
--   replaces 0054's (owner_id) index, which it covers. (The global
--   AD-reference branch, aircraft_id is null, is the costly one at scale and
--   is not changed here.)
--
-- References between aircraft-scoped rows without an index on the referencing
--   column: deleting the parent (a page, entry, visit, provider, completion)
--   scans the child table for ON DELETE SET NULL / CASCADE, and 0128's guards
--   do not need them. Partial (`is not null`) because most are sparse.
--
-- Lock profile and the CONCURRENTLY trade-off: migrations here run inside a
-- transaction (scripts/test-owner-workspace.py, supabase/tests/run-migrations.sh
-- and Supabase's apply_migration all wrap each file), and CREATE INDEX
-- CONCURRENTLY cannot run in a transaction block. A plain CREATE INDEX takes a
-- SHARE lock and holds it until this file commits, so writes to change_log,
-- page and log_entry wait for every build here. Every synced write inserts
-- into change_log (log_change()), so on a large project that stalls all
-- synced writes. Before applying this file to a project with real data, the
-- change_log, page and log_entry indexes MUST be pre-built CONCURRENTLY,
-- outside a transaction, and checked valid: docs/deploy-prerequisites.md
-- ("Migrations 0130 and 0131") has the five statements and the check. This
-- file then finds them and builds only the small tables' indexes and drops
-- the superseded index, a brief catalog lock. lock_timeout makes a deploy
-- that queues behind a long transaction fail fast instead of blocking writes.
-- ===========================================================================

set local lock_timeout = '5s';

create index if not exists change_log_owner_seq_idx on change_log (owner_id, seq) where owner_id is not null;
drop index if exists change_log_owner_idx;

create index if not exists page_duplicate_of_idx on page (duplicate_of_page_id) where duplicate_of_page_id is not null;
create index if not exists log_entry_supersedes_idx on log_entry (supersedes_entry_id) where supersedes_entry_id is not null;
create index if not exists log_entry_authored_superseded_by_idx on log_entry (authored_superseded_by) where authored_superseded_by is not null;
create index if not exists component_install_entry_idx on component (install_entry_id) where install_entry_id is not null;
create index if not exists component_removal_entry_idx on component (removal_entry_id) where removal_entry_id is not null;
create index if not exists ad_compliance_component_idx on ad_compliance (component_id) where component_id is not null;
create index if not exists ad_compliance_provider_idx on ad_compliance (provider_id) where provider_id is not null;
create index if not exists ad_compliance_reference_entry_idx on ad_compliance (reference_entry_id) where reference_entry_id is not null;
create index if not exists ad_compliance_verified_page_idx on ad_compliance (verified_report_page_id) where verified_report_page_id is not null;
create index if not exists maintenance_item_provider_idx on maintenance_item (provider_id) where provider_id is not null;
create index if not exists planned_visit_provider_idx on planned_visit (provider_id) where provider_id is not null;
create index if not exists mechanic_link_provider_idx on mechanic_link (provider_id) where provider_id is not null;
create index if not exists mechanic_link_visit_idx on mechanic_link (visit_id) where visit_id is not null;
create index if not exists item_completion_visit_idx on item_completion (visit_id) where visit_id is not null;
create index if not exists planned_visit_item_done_completion_idx on planned_visit_item (done_completion_id) where done_completion_id is not null;
create index if not exists reminder_log_visit_idx on reminder_log (visit_id) where visit_id is not null;
create index if not exists time_check_dismissal_entry_idx on time_check_dismissal (log_entry_id);
create index if not exists scan_batch_logbook_idx on scan_batch (logbook_id);
create index if not exists squawk_resolved_entry_idx on squawk (resolved_log_entry_id) where resolved_log_entry_id is not null;
create index if not exists equipment_proposal_page_idx on equipment_proposal (page_id) where page_id is not null;
create index if not exists weight_balance_source_page_idx on weight_balance (source_page_id) where source_page_id is not null;
create index if not exists oil_addition_component_idx on oil_addition (component_id) where component_id is not null;
create index if not exists oil_analysis_sample_component_idx on oil_analysis_sample (component_id) where component_id is not null;
create index if not exists oil_analysis_sample_source_page_idx on oil_analysis_sample (source_page_id) where source_page_id is not null;
create index if not exists oil_analysis_sample_source_inbox_idx on oil_analysis_sample (source_inbox_id) where source_inbox_id is not null;
create index if not exists aircraft_inbox_document_idx on aircraft_inbox (document_id) where document_id is not null;
create index if not exists aircraft_expense_document_idx on aircraft_expense (document_id) where document_id is not null;
create index if not exists aircraft_expense_log_entry_idx on aircraft_expense (log_entry_id) where log_entry_id is not null;
create index if not exists engine_observation_component_idx on engine_observation (component_id);
create index if not exists engine_observation_source_entry_idx on engine_observation (source_entry_id) where source_entry_id is not null;
create index if not exists engine_observation_source_page_idx on engine_observation (source_page_id) where source_page_id is not null;
create index if not exists backup_run_schedule_idx on backup_run (schedule_id);
