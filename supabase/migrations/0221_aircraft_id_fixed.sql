-- ===========================================================================
-- 0221 — A row never moves to another aircraft (PEN-01, pen-test W8).
--
-- RLS lets an editor update an aircraft's child rows when can_edit_aircraft()
-- holds for the new row too. Someone who edits A's aircraft and owns their own
-- could therefore re-point A's squawk (or any row whose links don't pin it,
-- which guard_aircraft_links() only checks when a link column is set) at their
-- own aircraft and take it. No feature moves rows between aircraft, so
-- aircraft_id is now fixed once set, for every role, on every public table
-- that has one. Setting it to null stays possible, so ON DELETE SET NULL keys
-- (audit and access logs) keep working when an aircraft is deleted, and a
-- null aircraft_id may still be filled in.
-- ===========================================================================

create function forbid_aircraft_move() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if old.aircraft_id is not null and new.aircraft_id is not null and new.aircraft_id is distinct from old.aircraft_id then
    raise exception '%.aircraft_id cannot change: a row stays with its aircraft', tg_table_name
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function forbid_aircraft_move() from public, anon, authenticated;

do $$
declare t text;
begin
  for t in
    select c.table_name
      from information_schema.columns c
      join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name
     where c.table_schema = 'public' and c.column_name = 'aircraft_id' and tb.table_type = 'BASE TABLE'
     order by c.table_name
  loop
    execute format(
      'create trigger aircraft_id_fixed before update of aircraft_id on public.%I for each row execute function public.forbid_aircraft_move()',
      t);
  end loop;
end $$;
