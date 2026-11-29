-- Two copies of one detected gap, as concurrent refreshes could store them; the
-- owner explained the second. 0126 must keep that one (checked in p0-integrity.sql).
insert into logbook_gap (id, aircraft_id, logbook_id, from_date, to_date, source, status, status_set_at, created_at) values
  ('61260000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '1998-01-01', '2003-01-01', 'coverage_rule', 'open', null, now() - interval '2 days'),
  ('61260000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '1998-01-01', '2003-01-01', 'coverage_rule', 'no_pages_exist', now() - interval '1 day', now() - interval '1 day');
