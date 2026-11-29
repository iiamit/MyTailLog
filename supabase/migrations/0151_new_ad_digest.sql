-- ===========================================================================
-- 0151 — "A new AD may apply" line in the daily digest and inbox (M12.2).
--
-- Opt-in (profile.preferences.alerts.new_ads, off by default; no schema change
-- for the preference). When the catalog first stores an AD that names an
-- owner's airframe, engine or propeller model, the daily job adds one line,
-- worded as a lead, to that day's digest email and inbox.
--
-- ad_catalog.updated_at moves on every weekly upsert, so it cannot say what is
-- new. first_seen_at is set once, on insert; the ingest upsert never names it.
-- Rows already in the catalog are dated a month back so turning this on never
-- floods anyone with the whole back catalogue.
--
-- reminder_log gains the kind 'new_ad' (item_key 'newad:<AD number>'): its
-- unique key keeps each AD to one line per user, aircraft and channel, and an
-- email that carries only these lines still counts toward the one digest a day.
--
-- Locks: the column comes with a constant default (no table rewrite, no NOT
-- NULL scan), then the existing rows are back-dated. The kind check is added
-- NOT VALID, so this migration doesn't scan reminder_log (which grows without
-- bound) under ACCESS EXCLUSIVE; 0152 validates it in its own transaction.
-- ===========================================================================

alter table ad_catalog add column first_seen_at timestamptz not null default now();
update ad_catalog set first_seen_at = least(updated_at, now() - interval '30 days');
create index ad_catalog_first_seen_idx on ad_catalog (first_seen_at desc);

alter table reminder_log drop constraint reminder_log_kind_check;
alter table reminder_log add constraint reminder_log_kind_check
  check (kind in ('lead','lapse','weekly','visit','visit_risk','document','reading_done','gap','new_ad')) not valid;
