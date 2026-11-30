-- TST-03: row-level security on the tables 0073-0118 added without an SQL test: logbook_gap, reminder_snooze,
-- engine_observation, time_check_dismissal, visit_suggestion_dismissal and aircraft_expense. Each is read, inserted,
-- updated and deleted as the owner, an editor, a viewer and an outsider who owns another aircraft. Rollback-only.
--
-- Expected (09 §2, 0073/0074/0079/0081/0118):
--   gap, time check, visit suggestion, engine observation: viewers and up read; editors and up write.
--   aircraft_expense: the owner only, for every operation (editors and viewers read nothing).
--   reminder_snooze: each user reads and writes only their own, on an aircraft they can see (viewers included).
begin;
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-00000000000a','owner@example.test'),
 ('00000000-0000-0000-0000-00000000000b','viewer@example.test'),
 ('00000000-0000-0000-0000-00000000000e','editor@example.test'),
 ('11300000-0000-4000-a000-0000000000cc','outsider@example.test') on conflict(id) do nothing;
insert into aircraft(id,owner_id,tail_number) values
 ('11300000-0000-4000-a000-000000000001','00000000-0000-0000-0000-00000000000a','N130QA'),
 ('11300000-0000-4000-a000-000000000002','11300000-0000-4000-a000-0000000000cc','N130QB');
insert into aircraft_share(aircraft_id,invited_email,role,invited_by) values
 ('11300000-0000-4000-a000-000000000001','editor@example.test','editor','00000000-0000-0000-0000-00000000000a'),
 ('11300000-0000-4000-a000-000000000001','viewer@example.test','viewer','00000000-0000-0000-0000-00000000000a');
insert into logbook(id,aircraft_id,type) values
 ('11300000-0000-4000-a000-000000000010','11300000-0000-4000-a000-000000000001','engine'),
 ('11300000-0000-4000-a000-000000000020','11300000-0000-4000-a000-000000000002','engine');
insert into page(id,logbook_id,aircraft_id,storage_path) values
 ('11300000-0000-4000-a000-000000000011','11300000-0000-4000-a000-000000000010','11300000-0000-4000-a000-000000000001','11300000-0000-4000-a000-000000000001/pages/p1.jpg');
-- Entries 1-5 for time checks: the fixture uses entry 1 (engine); role n inserts against entry n (prop).
insert into log_entry(id,page_id,logbook_id,aircraft_id,entry_date)
select ('11300000-0000-4000-a000-00000000010'||n)::uuid,'11300000-0000-4000-a000-000000000011','11300000-0000-4000-a000-000000000010','11300000-0000-4000-a000-000000000001',make_date(2020,n,1)
from generate_series(1,5) n;
-- One entry on B, so a move of an A row to B can carry B's own references past the link guard (0128).
insert into page(id,logbook_id,aircraft_id,storage_path) values
 ('11300000-0000-4000-a000-000000000021','11300000-0000-4000-a000-000000000020','11300000-0000-4000-a000-000000000002','11300000-0000-4000-a000-000000000002/pages/p1.jpg');
insert into log_entry(id,page_id,logbook_id,aircraft_id,entry_date) values
 ('11300000-0000-4000-a000-000000000201','11300000-0000-4000-a000-000000000021','11300000-0000-4000-a000-000000000020','11300000-0000-4000-a000-000000000002','2020-01-01');
insert into component(id,aircraft_id,name,category) values
 ('11300000-0000-4000-a000-000000000012','11300000-0000-4000-a000-000000000001','Engine','engine'),
 ('11300000-0000-4000-a000-000000000022','11300000-0000-4000-a000-000000000002','Engine','engine');

-- One row of each table on A (and a gap and an expense on the outsider's B), written as the table owner.
insert into logbook_gap(id,aircraft_id,logbook_id,from_date,to_date,note) values
 ('11300000-0000-4000-a000-000000000031','11300000-0000-4000-a000-000000000001','11300000-0000-4000-a000-000000000010','2010-01-01','2012-01-01','asked the seller'),
 ('11300000-0000-4000-a000-000000000032','11300000-0000-4000-a000-000000000002','11300000-0000-4000-a000-000000000020','2010-01-01','2012-01-01',null);
insert into time_check_dismissal(id,aircraft_id,component,log_entry_id,written_value,calculated_value,action) values
 ('11300000-0000-4000-a000-000000000041','11300000-0000-4000-a000-000000000001','engine','11300000-0000-4000-a000-000000000101',100.0,101.0,'agree');
insert into visit_suggestion_dismissal(id,aircraft_id,suggestion_key) values
 ('11300000-0000-4000-a000-000000000051','11300000-0000-4000-a000-000000000001','fixture');
insert into engine_observation(id,aircraft_id,component_id,event_date,kind) values
 ('11300000-0000-4000-a000-000000000061','11300000-0000-4000-a000-000000000001','11300000-0000-4000-a000-000000000012','2019-01-01','overhaul');
insert into aircraft_expense(id,aircraft_id,date,currency,amount_minor,category,cost_type,basis) values
 ('11300000-0000-4000-a000-000000000071','11300000-0000-4000-a000-000000000001','2026-01-01','USD',12500,'fuel','variable','actual'),
 ('11300000-0000-4000-a000-000000000072','11300000-0000-4000-a000-000000000002','2026-01-01','USD',100,'fuel','variable','actual');
insert into reminder_snooze(id,user_id,aircraft_id,item_key,due_signature) values
 ('11300000-0000-4000-a000-000000000081','00000000-0000-0000-0000-00000000000a','11300000-0000-4000-a000-000000000001','mx:annual','fixture'),
 ('11300000-0000-4000-a000-000000000082','00000000-0000-0000-0000-00000000000b','11300000-0000-4000-a000-000000000001','mx:annual','fixture');

-- Helpers (security invoker, so the statement runs as the impersonated user under RLS). Rolled back with the rest.
-- tst03_rows: rows the statement touched; -1 when RLS refused it outright (WITH CHECK). -2 only when the caller names
-- the guard trigger that may refuse first: validate_engine_observation runs before RLS and can't see a component on an
-- aircraft the caller has no access to. Any other exception propagates, so an unrelated trigger error can't pass for
-- an RLS refusal.
create function tst03_rows(stmt text, guard text default null) returns int language plpgsql as $$
declare n int;
begin
  execute stmt;
  get diagnostics n = row_count;
  return n;
exception
  when insufficient_privilege then return -1;
  when raise_exception then
    if guard is not null and sqlerrm = guard then return -2; end if;
    raise;
end $$;
-- The engine observation guard's refusal for a component that is not on the row's aircraft (or not visible).
create function tst03_engine_guard() returns text language sql as $$ select 'Choose an engine on this aircraft'::text $$;
create function tst03_count(stmt text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute format('select count(*) from (%s) q', stmt) into n;
  return n;
end $$;
-- One insert per table on A, with keys unique to role n (1 outsider, 2 viewer, 3 editor, 4 owner).
create function tst03_inserts(n int) returns table(t text, stmt text) language sql as $$
  values
  ('logbook_gap', format('insert into logbook_gap(aircraft_id,logbook_id,from_date,to_date) values (%L,%L,%L,%L)',
     '11300000-0000-4000-a000-000000000001','11300000-0000-4000-a000-000000000010',make_date(1990+n,1,1),make_date(1990+n,6,1))),
  ('time_check_dismissal', format('insert into time_check_dismissal(aircraft_id,component,log_entry_id,written_value,calculated_value,action) values (%L,''prop'',%L,1,2,''agree'')',
     '11300000-0000-4000-a000-000000000001','11300000-0000-4000-a000-00000000010'||n)),
  ('visit_suggestion_dismissal', format('insert into visit_suggestion_dismissal(aircraft_id,suggestion_key) values (%L,%L)',
     '11300000-0000-4000-a000-000000000001','role-'||n)),
  ('engine_observation', format('insert into engine_observation(id,aircraft_id,component_id,event_date,kind) values (gen_random_uuid(),%L,%L,%L,''overhaul'')',
     '11300000-0000-4000-a000-000000000001','11300000-0000-4000-a000-000000000012',make_date(2000+n,1,1))),
  ('aircraft_expense', format('insert into aircraft_expense(id,aircraft_id,date,currency,amount_minor,category,cost_type,basis) values (gen_random_uuid(),%L,%L,''USD'',100,''fuel'',''variable'',''actual'')',
     '11300000-0000-4000-a000-000000000001',make_date(2000+n,1,1))),
  ('reminder_snooze', format('insert into reminder_snooze(user_id,aircraft_id,item_key,due_signature) values (auth.uid(),%L,''mx:annual'',%L)',
     '11300000-0000-4000-a000-000000000001','role-'||n))
$$;
-- The row role n inserted, by its unique key.
create function tst03_own(n int) returns table(t text, filter text) language sql as $$
  values
  ('logbook_gap', format('from_date=%L', make_date(1990+n,1,1))),
  ('time_check_dismissal', format('component=''prop'' and log_entry_id=%L', '11300000-0000-4000-a000-00000000010'||n)),
  ('visit_suggestion_dismissal', format('suggestion_key=%L', 'role-'||n)),
  ('engine_observation', format('event_date=%L', make_date(2000+n,1,1))),
  ('aircraft_expense', format('date=%L', make_date(2000+n,1,1))),
  ('reminder_snooze', format('due_signature=%L', 'role-'||n))
$$;

-- ---------------------------------------------------------------- outsider (owns B, nothing on A)
set local role authenticated;
set local request.jwt.claims='{"sub":"11300000-0000-4000-a000-0000000000cc","email":"outsider@example.test"}';
do $$ declare r record; begin
  for r in select * from tst03_inserts(1) loop
    assert tst03_count(format('select 1 from %I where aircraft_id=%L', r.t, '11300000-0000-4000-a000-000000000001')) = 0, 'outsider reads ' || r.t;
    assert tst03_rows(format('update %I set aircraft_id=aircraft_id where aircraft_id=%L', r.t, '11300000-0000-4000-a000-000000000001')) = 0, 'outsider updates ' || r.t;
    assert tst03_rows(format('delete from %I where aircraft_id=%L', r.t, '11300000-0000-4000-a000-000000000001')) = 0, 'outsider deletes ' || r.t;
    if r.t = 'engine_observation' then
      assert tst03_rows(r.stmt, tst03_engine_guard()) = -2, 'outsider inserts engine_observation on A';
    else
      assert tst03_rows(r.stmt) = -1, 'outsider inserts ' || r.t || ' on A';
    end if;
  end loop;
  -- WITH CHECK on a move: their own B gap and expense cannot be re-pointed at A. The gap moves with A's logbook,
  -- so the link guard (0128) is satisfied and the refusal is the policy's.
  assert tst03_rows('update logbook_gap set aircraft_id=''11300000-0000-4000-a000-000000000001'', logbook_id=''11300000-0000-4000-a000-000000000010'' where id=''11300000-0000-4000-a000-000000000032''') = -1, 'outsider moves own gap onto A';
  assert tst03_rows('update aircraft_expense set aircraft_id=''11300000-0000-4000-a000-000000000001'' where id=''11300000-0000-4000-a000-000000000072''') = -1, 'outsider moves own expense onto A';
  -- Still the owner of B: their own gap and expense are theirs.
  assert tst03_count('select 1 from logbook_gap where aircraft_id=''11300000-0000-4000-a000-000000000002''') = 1, 'outsider cannot read own gap';
  assert tst03_count('select 1 from aircraft_expense where aircraft_id=''11300000-0000-4000-a000-000000000002''') = 1, 'outsider cannot read own expense';
end $$;
reset role;

-- ---------------------------------------------------------------- viewer
set local role authenticated;
set local request.jwt.claims='{"sub":"00000000-0000-0000-0000-00000000000b","email":"viewer@example.test"}';
do $$ declare r record; readable constant text[] = array['logbook_gap','time_check_dismissal','visit_suggestion_dismissal','engine_observation'];
begin
  for r in select * from tst03_inserts(2) loop
    if r.t = 'reminder_snooze' then continue; end if;
    assert tst03_count(format('select 1 from %I where aircraft_id=%L', r.t, '11300000-0000-4000-a000-000000000001')) = case when r.t = any(readable) then 1 else 0 end,
      'viewer read of ' || r.t;
    assert tst03_rows(format('update %I set aircraft_id=aircraft_id where aircraft_id=%L', r.t, '11300000-0000-4000-a000-000000000001')) = 0, 'viewer updates ' || r.t;
    assert tst03_rows(format('delete from %I where aircraft_id=%L', r.t, '11300000-0000-4000-a000-000000000001')) = 0, 'viewer deletes ' || r.t;
    assert tst03_rows(r.stmt) = -1, 'viewer inserts ' || r.t;
  end loop;
  assert tst03_count('select 1 from logbook_gap where aircraft_id=''11300000-0000-4000-a000-000000000002''') = 0, 'viewer reads another aircraft''s gap';
  -- Snoozes: their own only (the spec lets a viewer snooze), never the owner's, never in someone else's name.
  assert tst03_count('select 1 from reminder_snooze') = 1, 'viewer reads another user''s snooze';
  assert tst03_rows('update reminder_snooze set until_at=now() where id=''11300000-0000-4000-a000-000000000081''') = 0, 'viewer updates the owner''s snooze';
  assert tst03_rows('delete from reminder_snooze where id=''11300000-0000-4000-a000-000000000081''') = 0, 'viewer deletes the owner''s snooze';
  assert tst03_rows('update reminder_snooze set until_at=now() where id=''11300000-0000-4000-a000-000000000082''') = 1, 'viewer cannot update own snooze';
  assert tst03_rows((select stmt from tst03_inserts(2) where t='reminder_snooze')) = 1, 'viewer cannot snooze';
  assert tst03_rows('insert into reminder_snooze(user_id,aircraft_id,item_key,due_signature) values (''00000000-0000-0000-0000-00000000000a'',''11300000-0000-4000-a000-000000000001'',''mx:annual'',''forged'')') = -1,
    'viewer snoozes in the owner''s name';
  assert tst03_rows('insert into reminder_snooze(user_id,aircraft_id,item_key,due_signature) values (auth.uid(),''11300000-0000-4000-a000-000000000002'',''mx:annual'',''elsewhere'')') = -1,
    'viewer snoozes an aircraft they cannot see';
end $$;
reset role;

-- ---------------------------------------------------------------- editor
set local role authenticated;
set local request.jwt.claims='{"sub":"00000000-0000-0000-0000-00000000000e","email":"editor@example.test"}';
do $$ declare r record; o record; begin
  for r in select * from tst03_inserts(3) loop
    if r.t = 'reminder_snooze' then continue; end if;
    if r.t = 'aircraft_expense' then
      assert tst03_count('select 1 from aircraft_expense') = 0, 'editor reads finances';
      assert tst03_rows('update aircraft_expense set notes=''x'' where aircraft_id=''11300000-0000-4000-a000-000000000001''') = 0, 'editor updates finances';
      assert tst03_rows('delete from aircraft_expense where aircraft_id=''11300000-0000-4000-a000-000000000001''') = 0, 'editor deletes finances';
      assert tst03_rows(r.stmt) = -1, 'editor inserts finances';
      continue;
    end if;
    assert tst03_count(format('select 1 from %I where aircraft_id=%L', r.t, '11300000-0000-4000-a000-000000000001')) = 1, 'editor cannot read ' || r.t;
    assert tst03_rows(format('update %I set aircraft_id=aircraft_id where aircraft_id=%L', r.t, '11300000-0000-4000-a000-000000000001')) = 1, 'editor cannot update ' || r.t;
    assert tst03_rows(r.stmt) = 1, 'editor cannot insert ' || r.t;
    select * into o from tst03_own(3) x where x.t = r.t;
    assert tst03_rows(format('delete from %I where %s', r.t, o.filter)) = 1, 'editor cannot delete ' || r.t;
  end loop;
  assert tst03_count('select 1 from reminder_snooze') = 0, 'editor reads other users'' snoozes';
  assert tst03_rows('delete from reminder_snooze') = 0, 'editor deletes other users'' snoozes';
  assert tst03_rows((select stmt from tst03_inserts(3) where t='reminder_snooze')) = 1, 'editor cannot snooze';
  -- WITH CHECK on a move: an A row cannot be re-pointed at B, which the editor has no access to. The gap and the
  -- time check move with B's own logbook and entry, so the link guard (0128) is satisfied and the refusal is the
  -- policy's. Since 0221 the aircraft_id guard refuses every move first (42501), before the engine guard runs.
  assert tst03_rows('update logbook_gap set aircraft_id=''11300000-0000-4000-a000-000000000002'', logbook_id=''11300000-0000-4000-a000-000000000020'' where id=''11300000-0000-4000-a000-000000000031''') = -1, 'editor moves a gap to B';
  assert tst03_rows('update time_check_dismissal set aircraft_id=''11300000-0000-4000-a000-000000000002'', log_entry_id=''11300000-0000-4000-a000-000000000201'' where id=''11300000-0000-4000-a000-000000000041''') = -1, 'editor moves a time check to B';
  assert tst03_rows('update visit_suggestion_dismissal set aircraft_id=''11300000-0000-4000-a000-000000000002'' where id=''11300000-0000-4000-a000-000000000051''') = -1, 'editor moves a visit dismissal to B';
  assert tst03_rows('update engine_observation set aircraft_id=''11300000-0000-4000-a000-000000000002'' where id=''11300000-0000-4000-a000-000000000061''') = -1, 'editor moves an observation to B';
end $$;
reset role;

-- ---------------------------------------------------------------- owner
set local role authenticated;
set local request.jwt.claims='{"sub":"00000000-0000-0000-0000-00000000000a","email":"owner@example.test"}';
do $$ declare r record; o record; begin
  for r in select * from tst03_inserts(4) loop
    if r.t = 'reminder_snooze' then continue; end if;
    assert tst03_count(format('select 1 from %I where aircraft_id=%L', r.t, '11300000-0000-4000-a000-000000000001')) = 1, 'owner cannot read ' || r.t;
    assert tst03_rows(format('update %I set aircraft_id=aircraft_id where aircraft_id=%L', r.t, '11300000-0000-4000-a000-000000000001')) = 1, 'owner cannot update ' || r.t;
    assert tst03_rows(r.stmt) = 1, 'owner cannot insert ' || r.t;
    select * into o from tst03_own(4) x where x.t = r.t;
    assert tst03_rows(format('delete from %I where %s', r.t, o.filter)) = 1, 'owner cannot delete ' || r.t;
    -- Owning A gives nothing on B.
    assert tst03_count(format('select 1 from %I where aircraft_id=%L', r.t, '11300000-0000-4000-a000-000000000002')) = 0, 'owner reads B''s ' || r.t;
  end loop;
  -- The owner's snoozes are their own too: the viewer's and the editor's stay private.
  assert tst03_count('select 1 from reminder_snooze') = 1, 'owner reads other users'' snoozes';
  assert tst03_rows('update reminder_snooze set until_at=now() where user_id<>auth.uid()') = 0, 'owner updates other users'' snoozes';
  assert tst03_rows('delete from reminder_snooze where user_id<>auth.uid()') = 0, 'owner deletes other users'' snoozes';
  assert tst03_rows('delete from reminder_snooze where id=''11300000-0000-4000-a000-000000000081''') = 1, 'owner cannot delete own snooze';
end $$;
reset role;

-- As the table owner again: every refused write above left the rows as they were.
do $$ begin
  assert (select count(*) from reminder_snooze where aircraft_id='11300000-0000-4000-a000-000000000001') = 3, 'snooze rows (viewer fixture, viewer and editor inserts)';
  assert (select count(*) from aircraft_expense where aircraft_id='11300000-0000-4000-a000-000000000001') = 1, 'only the fixture expense remains';
  assert (select note from logbook_gap where id='11300000-0000-4000-a000-000000000031') = 'asked the seller', 'gap note changed';
  assert (select count(*) from logbook_gap where aircraft_id='11300000-0000-4000-a000-000000000001') = 1, 'gap rows';
  assert (select aircraft_id from logbook_gap where id='11300000-0000-4000-a000-000000000032') = '11300000-0000-4000-a000-000000000002', 'B''s gap moved';
  assert (select aircraft_id from aircraft_expense where id='11300000-0000-4000-a000-000000000072') = '11300000-0000-4000-a000-000000000002', 'B''s expense moved';
  assert (select count(*) from time_check_dismissal where aircraft_id='11300000-0000-4000-a000-000000000002') = 0, 'a time check moved to B';
  assert (select count(*) from visit_suggestion_dismissal where aircraft_id='11300000-0000-4000-a000-000000000002') = 0, 'a visit dismissal moved to B';
  assert (select count(*) from engine_observation where aircraft_id='11300000-0000-4000-a000-000000000002') = 0, 'an observation moved to B';
end $$;
rollback;
