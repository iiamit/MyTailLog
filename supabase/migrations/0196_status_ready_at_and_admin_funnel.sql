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
-- The stamp never moves once set, and never clears. Aircraft that were already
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
--                              last 30 days) and record-room sign-ups.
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

create function stamp_status_ready_aircraft_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform stamp_status_ready(new.id);
  return null;
end $$;
revoke all on function stamp_status_ready_trigger(), stamp_status_ready_aircraft_trigger() from public, anon, authenticated;

create trigger maintenance_item_stamps_status_ready
  after insert or update of last_done_date, kind on maintenance_item
  for each row when (new.kind = 'annual' and new.last_done_date is not null)
  execute function stamp_status_ready_trigger();
create trigger hours_reading_stamps_status_ready
  after insert on hours_reading
  for each row execute function stamp_status_ready_trigger();
create trigger aircraft_enrollment_stamps_status_ready
  after update of enrollment_tach, enrollment_hobbs on aircraft
  for each row when (new.status_ready_at is null and (new.enrollment_tach is not null or new.enrollment_hobbs is not null))
  execute function stamp_status_ready_aircraft_trigger();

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

create view admin_room_funnel as
select
  (select count(*) from record_room)::int as rooms_created,
  (select count(*) from record_room where created_at > now() - interval '30 days')::int as rooms_created_30d,
  (select count(distinct room_id) from record_room_view)::int as rooms_viewed,
  (select count(distinct room_id) from record_room_view where created_at > now() - interval '30 days')::int as rooms_viewed_30d,
  (select count(distinct coalesce(session_key, ip_hash, id::text)) from record_room_view where created_at > now() - interval '30 days')::int as room_visitors_30d,
  (select count(*) from profile where not is_admin and signup_source->>'ref' like 'record-room%')::int as room_signups,
  (select count(*) from profile where not is_admin and signup_source->>'ref' like 'record-room%' and created_at > now() - interval '30 days')::int as room_signups_30d,
  (select count(*) from profile where not is_admin and signup_source->>'ref' = 'mechanic-link')::int as mechanic_link_signups;

revoke all on admin_owner_activation, admin_activation_cohorts, admin_signups_by_landing, admin_room_funnel from public, anon, authenticated;
grant select on admin_owner_activation, admin_activation_cohorts, admin_signups_by_landing, admin_room_funnel to service_role;
