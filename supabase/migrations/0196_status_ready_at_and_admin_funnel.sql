-- ===========================================================================
-- 0196 — Write aircraft.status_ready_at, and the admin activation funnel (GRO-04).
--
-- 0082 added aircraft.status_ready_at ("first time owner_status_ready() became
-- true") but nothing wrote it. Status ready is the activation point of 0066: an
-- annual with a last-done date plus a current meter (an enrollment value or a
-- reading). The three writes that can complete it now stamp it, once:
--   * an annual maintenance item gets (or changes) its last-done date,
--   * an hours reading is added,
--   * the aircraft's enrollment tach or hobbs is set.
-- The stamp never moves once set, and never clears, and it never bumps the
-- aircraft's updated_at (the sync v2 conflict base) on its own. Aircraft that were already
-- ready before this migration are not backfilled (a backfill would rewrite every
-- such aircraft row and its sync change log); the funnel views estimate their
-- moment instead (status_ready_estimate below), and label it so.
--
-- Admin views (service role only, like admin_growth_funnel; first-party data
-- only, no page-view tracking):
--   admin_activation_cohorts   weekly sign-up cohorts: share reaching Status
--                              ready within 1 h, 24 h and 7 days of sign-up.
--   admin_signups_by_landing   sign-ups by the first-touch landing page
--                              (signup_source.landing, grouped by its first
--                              path segment: /ads/*, /guides/*, /).
--   admin_room_funnel          record rooms created and viewed (all time and
--                              last 30 days) and record-room sign-ups, with
--                              the public sample room on its own.
-- The onboarding-email stage outcomes view is in 0197 with the new stages.
-- ===========================================================================

/** Stamp p_aircraft's status_ready_at the first time it is Status ready. A no-op once stamped. */
create function stamp_status_ready(p_aircraft uuid) returns void
language sql security definer set search_path = public as $$
  update aircraft a set status_ready_at = now()
   where a.id = p_aircraft
     and a.status_ready_at is null
     and exists (select 1 from maintenance_item m where m.aircraft_id = a.id and m.kind = 'annual' and m.last_done_date is not null)
     and (a.enrollment_tach is not null or a.enrollment_hobbs is not null
          or exists (select 1 from hours_reading h where h.aircraft_id = a.id));
$$;
revoke all on function stamp_status_ready(uuid) from public, anon, authenticated;
grant execute on function stamp_status_ready(uuid) to service_role;

create function stamp_status_ready_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform stamp_status_ready(new.aircraft_id);
  return null;
end $$;

-- The enrollment path stamps in a BEFORE trigger, so the stamp lands in the client's own row version (the
-- updated_at it gets back stays the sync base).
create function stamp_status_ready_aircraft_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from maintenance_item m where m.aircraft_id = new.id and m.kind = 'annual' and m.last_done_date is not null) then
    new.status_ready_at := now();
  end if;
  return new;
end $$;

-- The other two paths stamp the aircraft row from a child-row trigger. That stamp is bookkeeping, not an edit:
-- keep updated_at, so a client whose base is the aircraft's last updated_at gets no spurious sync conflict. Runs
-- after aircraft_updated_at (BEFORE triggers fire in name order) and only for an update that changed nothing but
-- status_ready_at.
create function keep_updated_at_on_status_stamp() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.status_ready_at is null and new.status_ready_at is not null
     and (to_jsonb(old) - 'status_ready_at' - 'updated_at') = (to_jsonb(new) - 'status_ready_at' - 'updated_at') then
    new.updated_at := old.updated_at;
  end if;
  return new;
end $$;
revoke all on function stamp_status_ready_trigger(), stamp_status_ready_aircraft_trigger(), keep_updated_at_on_status_stamp()
  from public, anon, authenticated;

create trigger maintenance_item_stamps_status_ready
  after insert or update of last_done_date, kind on maintenance_item
  for each row when (new.kind = 'annual' and new.last_done_date is not null)
  execute function stamp_status_ready_trigger();
create trigger hours_reading_stamps_status_ready
  after insert on hours_reading
  for each row execute function stamp_status_ready_trigger();
create trigger aircraft_enrollment_stamps_status_ready
  before update of enrollment_tach, enrollment_hobbs on aircraft
  for each row when (new.status_ready_at is null and (new.enrollment_tach is not null or new.enrollment_hobbs is not null))
  execute function stamp_status_ready_aircraft_trigger();
create trigger aircraft_zz_status_stamp_keeps_updated_at
  before update of status_ready_at on aircraft
  for each row execute function keep_updated_at_on_status_stamp();

/**
 * When an aircraft became Status ready: the stamp when there is one; for aircraft ready before 0196, an estimate,
 * the later of its first annual last-done record and its first meter (enrollment means the aircraft's creation).
 */
create function status_ready_estimate(a aircraft) returns timestamptz
language sql stable security definer set search_path = public as $$
  select coalesce(a.status_ready_at, (
    select greatest(
      (select min(m.created_at) from maintenance_item m where m.aircraft_id = a.id and m.kind = 'annual' and m.last_done_date is not null),
      case when a.enrollment_tach is not null or a.enrollment_hobbs is not null then a.created_at
           else (select min(h.created_at) from hours_reading h where h.aircraft_id = a.id) end)
    where exists (select 1 from maintenance_item m where m.aircraft_id = a.id and m.kind = 'annual' and m.last_done_date is not null)
      and (a.enrollment_tach is not null or a.enrollment_hobbs is not null
           or exists (select 1 from hours_reading h where h.aircraft_id = a.id))));
$$;
revoke all on function status_ready_estimate(aircraft) from public, anon, authenticated;
grant execute on function status_ready_estimate(aircraft) to service_role;

-- Each non-admin account and the moment its first owned (non-demo) aircraft became Status ready.
create view admin_owner_activation as
select p.id as user_id, p.created_at as signed_up_at, p.signup_source,
  (select min(status_ready_estimate(a)) from aircraft a where a.owner_id = p.id and not a.is_demo) as status_ready_at,
  exists (select 1 from aircraft a where a.owner_id = p.id and not a.is_demo and a.status_ready_at is null
          and status_ready_estimate(a) is not null) as estimated
from profile p
where not p.is_admin;

create view admin_activation_cohorts as
select date_trunc('week', signed_up_at)::date as week,
  count(*)::int as signed_up,
  count(*) filter (where status_ready_at <= signed_up_at + interval '1 hour')::int as ready_1h,
  count(*) filter (where status_ready_at <= signed_up_at + interval '24 hours')::int as ready_24h,
  count(*) filter (where status_ready_at <= signed_up_at + interval '7 days')::int as ready_7d,
  count(*) filter (where status_ready_at is not null)::int as ready_ever,
  count(*) filter (where estimated)::int as estimated
from admin_owner_activation
group by 1;

create view admin_signups_by_landing as
select coalesce(
    case
      when signup_source->>'landing' is null or signup_source->>'landing' = '' then null
      when signup_source->>'landing' = '/' then '/'
      when signup_source->>'landing' ~ '^/[^/]+/.' then '/' || split_part(signup_source->>'landing', '/', 2) || '/*'
      else '/' || split_part(signup_source->>'landing', '/', 2)
    end, 'unknown') as landing,
  count(*)::int as signed_up,
  count(*) filter (where status_ready_at <= signed_up_at + interval '24 hours')::int as ready_24h,
  count(*) filter (where status_ready_at is not null)::int as ready_ever,
  count(*) filter (where signed_up_at > now() - interval '7 days')::int as last_7d
from admin_owner_activation
group by 1;

/** The public sample room's aircraft (app_setting sample_room_aircraft, 0199), or null. Admin funnel only. */
create function sample_room_aircraft() returns uuid
language sql stable security definer set search_path = public as $$
  select value::uuid from app_setting
   where key = 'sample_room_aircraft' and value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
$$;
revoke all on function sample_room_aircraft() from public, anon, authenticated;
grant execute on function sample_room_aircraft() to service_role;

-- Rooms owners send. The public sample room (GRO-06) is counted on its own: its anonymous visits and its sign-ups
-- (ref=sample-room) would otherwise swamp the rooms owners make.
create view admin_room_funnel as
select
  (select count(*) from record_room r where r.aircraft_id is distinct from sample_room_aircraft())::int as rooms_created,
  (select count(*) from record_room r where r.aircraft_id is distinct from sample_room_aircraft()
     and r.created_at > now() - interval '30 days')::int as rooms_created_30d,
  (select count(distinct v.room_id) from record_room_view v
    where v.room_id in (select r.id from record_room r where r.aircraft_id is distinct from sample_room_aircraft()))::int as rooms_viewed,
  (select count(distinct v.room_id) from record_room_view v
    where v.room_id in (select r.id from record_room r where r.aircraft_id is distinct from sample_room_aircraft())
      and v.created_at > now() - interval '30 days')::int as rooms_viewed_30d,
  (select count(distinct coalesce(v.session_key, v.ip_hash, v.id::text)) from record_room_view v
    where v.room_id in (select r.id from record_room r where r.aircraft_id is distinct from sample_room_aircraft())
      and v.created_at > now() - interval '30 days')::int as room_visitors_30d,
  (select count(*) from profile where not is_admin and signup_source->>'ref' like 'record-room%')::int as room_signups,
  (select count(*) from profile where not is_admin and signup_source->>'ref' like 'record-room%' and created_at > now() - interval '30 days')::int as room_signups_30d,
  (select count(*) from profile where not is_admin and signup_source->>'ref' = 'mechanic-link')::int as mechanic_link_signups,
  (select count(distinct coalesce(v.session_key, v.ip_hash, v.id::text)) from record_room_view v
    where v.room_id in (select r.id from record_room r where r.aircraft_id = sample_room_aircraft())
      and v.created_at > now() - interval '30 days')::int as sample_visitors_30d,
  (select count(*) from profile where not is_admin and signup_source->>'ref' = 'sample-room')::int as sample_signups;

revoke all on admin_owner_activation, admin_activation_cohorts, admin_signups_by_landing, admin_room_funnel from public, anon, authenticated;
grant select on admin_owner_activation, admin_activation_cohorts, admin_signups_by_landing, admin_room_funnel to service_role;
