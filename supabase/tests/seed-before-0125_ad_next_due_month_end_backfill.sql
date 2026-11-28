-- Rows stored before the month-end fix, so the 0125 data fix runs on real data
-- (checked in p0-integrity.sql). The first holds the old overflow value
-- (Aug 31 + 6 months stored as Mar 3); the second a hand-set due date that the
-- fix must leave alone; the third an ordinary mid-month date.
insert into ad_compliance (id, aircraft_id, kind, reference, recurring, interval_months, status, complied_date, next_due_date) values
  ('61250000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'ad', '0125-overflow', true, 6, 'complied', '2026-08-31', '2027-03-03'),
  ('61250000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'ad', '0125-planned',  true, 6, 'complied', '2026-08-31', '2027-01-15'),
  ('61250000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', 'ad', '0125-midmonth', true, 6, 'complied', '2026-08-15', '2027-02-15');
-- Keep the checks.sql invariant (one completion per complied AD).
insert into item_completion (aircraft_id, ad_compliance_id, done_date, source)
select aircraft_id, id, complied_date, 'import' from ad_compliance where id::text like '61250000-%';
