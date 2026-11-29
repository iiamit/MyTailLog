-- Legacy document rows for 0121's normalization: an allowed type in odd case,
-- a type that is no longer allowed, and one already correct. Aircraft from
-- seed-before-0069 (owner A).
insert into document (id, aircraft_id, type, title, mime_type) values
  ('12100000-0000-4000-a000-000000000001', '10000000-0000-0000-0000-000000000001', 'other', 'Old scan', 'IMAGE/PNG; charset=binary'),
  ('12100000-0000-4000-a000-000000000002', '10000000-0000-0000-0000-000000000001', 'other', 'Old vector', 'image/svg+xml'),
  ('12100000-0000-4000-a000-000000000003', '10000000-0000-0000-0000-000000000001', 'other', 'Registration', 'application/pdf');
