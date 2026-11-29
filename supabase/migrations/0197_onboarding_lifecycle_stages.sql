-- ===========================================================================
-- 0197 — Two onboarding email stages after setup (GRO-07), and their outcomes (GRO-04).
--
-- The setup stages of 0065 (aircraft, logbooks, extract, review, success) stop
-- once the first entry is confirmed. Two stages now follow the owner's year:
--   reminders_off   an aircraft reached Status ready (0196) at least a day ago
--                   and reminders are off (profile.preferences.notify_due is
--                   not true): one link to turn them on.
--   annual_handoff  an aircraft's annual is due within 60 days: "give your IA
--                   the records" (a record room or the annual packet).
-- Each is sent at most once per account, as every stage is (the unique
-- (user_id, stage) on onboarding_email_log), never to the demo aircraft, and
-- keeps the 3-day gap between any two emails. They don't count toward the cap
-- of three setup nudges, and the setup choice is unchanged: an account still
-- getting setup emails gets those first.
--
-- admin_onboarding_stage_outcomes: per stage, how many were sent and how many
-- accounts reached that stage's next milestone within 72 hours of the send
-- (14 days for annual_handoff, whose milestone is a record room). First-party
-- rows only.
-- ===========================================================================

alter table onboarding_email_log drop constraint onboarding_email_log_stage_check;
alter table onboarding_email_log add constraint onboarding_email_log_stage_check
  check (stage in ('aircraft', 'logbooks', 'extract', 'review', 'success', 'reminders_off', 'annual_handoff'));

create or replace function public.onboarding_email_candidates(p_preview boolean default false)
returns table(user_id uuid, email text, full_name text, unsubscribe_token uuid, stage text, is_catchup boolean, aircraft_id uuid, tail_number text)
language sql stable set search_path = public as $$
  with progress as (
    select p.id, p.email, p.full_name, p.onboarding_unsubscribe_token,
      p.created_at, p.created_at < campaign.launched_at as catchup,
      coalesce((p.preferences->>'notify_due')::boolean, false) as reminders_on,
      first_aircraft.id as first_id, first_aircraft.tail_number as first_tail,
      first_aircraft.created_at as first_created,
      pending_aircraft.id as pending_id, pending_aircraft.tail_number as pending_tail,
      unextracted_aircraft.id as unextracted_id, unextracted_aircraft.tail_number as unextracted_tail,
      ready_aircraft.id as ready_id, ready_aircraft.tail_number as ready_tail,
      annual_aircraft.id as annual_id, annual_aircraft.tail_number as annual_tail,
      exists (
        select 1 from public.aircraft a join public.page pg on pg.aircraft_id = a.id
        where a.owner_id = p.id and not a.is_demo
      ) as has_page,
      exists (
        select 1 from public.aircraft a join public.log_entry e on e.aircraft_id = a.id
        where a.owner_id = p.id and not a.is_demo
      ) as has_entry,
      exists (
        select 1 from public.aircraft a join public.log_entry e on e.aircraft_id = a.id
        where a.owner_id = p.id and not a.is_demo and e.owner_confirmed
      ) as has_confirmed
    from public.profile p
    cross join public.onboarding_email_campaign campaign
    left join lateral (
      select a.id, a.tail_number, a.created_at from public.aircraft a
      where a.owner_id = p.id and not a.is_demo
      order by a.created_at, a.id limit 1
    ) first_aircraft on true
    left join lateral (
      select a.id, a.tail_number from public.aircraft a
      join public.page pg on pg.aircraft_id = a.id
      join public.log_entry e on e.page_id = pg.id and not e.owner_confirmed
      where a.owner_id = p.id and not a.is_demo
        and pg.extraction_status = 'extracted'
        and pg.updated_at <= now() - interval '24 hours'
      order by pg.updated_at, pg.id limit 1
    ) pending_aircraft on true
    left join lateral (
      select a.id, a.tail_number from public.aircraft a
      join public.page pg on pg.aircraft_id = a.id
      where a.owner_id = p.id and not a.is_demo
        and pg.extraction_status in ('pending', 'failed')
        and pg.created_at <= now() - interval '24 hours'
      order by pg.created_at, pg.id limit 1
    ) unextracted_aircraft on true
    left join lateral (
      select a.id, a.tail_number from public.aircraft a
      where a.owner_id = p.id and not a.is_demo
        and a.status_ready_at <= now() - interval '24 hours'
      order by a.status_ready_at, a.id limit 1
    ) ready_aircraft on true
    left join lateral (
      select a.id, a.tail_number from public.aircraft a
      join public.maintenance_item m on m.aircraft_id = a.id and m.kind = 'annual' and m.last_done_date is not null
      where a.owner_id = p.id and not a.is_demo
        and coalesce(m.next_due_date, (date_trunc('month', m.last_done_date) + interval '13 months' - interval '1 day')::date)
            between current_date and current_date + 60
      order by coalesce(m.next_due_date, (date_trunc('month', m.last_done_date) + interval '13 months' - interval '1 day')::date), a.id
      limit 1
    ) annual_aircraft on true
    where (campaign.enabled or p_preview) and not p.is_admin and not p.onboarding_opt_out
      and p.email is not null
  ),
  logged as (
    select l.user_id,
      array_agg(l.stage) as stages,
      bool_or(l.is_catchup) as had_catchup,
      count(*) filter (where l.stage not in ('success', 'reminders_off', 'annual_handoff')) as setup_sent,
      bool_or(l.sent_at > now() - interval '3 days') as recent
    from public.onboarding_email_log l
    group by l.user_id
  ),
  -- The setup choice of 0065, unchanged.
  setup as (
    select progress.id, chosen.stage, progress.catchup,
      case when chosen.stage = 'review' then progress.pending_id
        when chosen.stage = 'extract' then progress.unextracted_id else progress.first_id end as aircraft_id,
      case when chosen.stage = 'review' then progress.pending_tail
        when chosen.stage = 'extract' then progress.unextracted_tail else progress.first_tail end as tail
    from progress
    left join logged on logged.user_id = progress.id
    cross join lateral (
      select case
        when progress.catchup then case
          when progress.first_id is null and progress.created_at <= now() - interval '24 hours' then 'aircraft'
          when not progress.has_page and not progress.has_entry
            and progress.first_created <= now() - interval '7 days' then 'logbooks'
          when progress.pending_id is not null and not progress.has_confirmed then 'review'
          when progress.unextracted_id is not null and not progress.has_confirmed then 'extract'
        end
        when progress.has_confirmed then 'success'
        when progress.pending_id is not null then 'review'
        when progress.unextracted_id is not null then 'extract'
        when progress.first_id is not null and not progress.has_page and not progress.has_entry
          and progress.first_created <= now() - interval '7 days' then 'logbooks'
        when progress.first_id is null and progress.created_at <= now() - interval '24 hours'
          then 'aircraft'
      end as stage
    ) chosen
    where chosen.stage is not null
      and not (chosen.stage = any (coalesce(logged.stages, '{}')))
      and (not progress.catchup or not coalesce(logged.had_catchup, false))
      and (chosen.stage = 'success' or (coalesce(logged.setup_sent, 0) < 3 and not coalesce(logged.recent, false)))
  ),
  -- After setup: the first unsent lifecycle stage that applies (the annual is time-bound, so it comes first).
  lifecycle as (
    select progress.id, life.stage, false as catchup, life.aircraft_id, life.tail
    from progress
    left join logged on logged.user_id = progress.id
    cross join lateral (
      select l.stage, l.aircraft_id, l.tail
      from (values
        (1, 'annual_handoff', progress.annual_id, progress.annual_tail),
        (2, 'reminders_off', case when not progress.reminders_on then progress.ready_id end, progress.ready_tail)
      ) as l(prio, stage, aircraft_id, tail)
      where l.aircraft_id is not null and not (l.stage = any (coalesce(logged.stages, '{}')))
      order by l.prio
      limit 1
    ) life
    where not coalesce(logged.recent, false)
  ),
  chosen as (
    select distinct on (c.id) c.*
    from (select setup.*, 0 as prio from setup union all select lifecycle.*, 1 from lifecycle) c
    order by c.id, c.prio
  )
  select progress.id, progress.email, progress.full_name, progress.onboarding_unsubscribe_token,
    chosen.stage, chosen.catchup, chosen.aircraft_id, chosen.tail
  from progress
  join chosen on chosen.id = progress.id;
$$;
revoke all on function public.onboarding_email_candidates(boolean) from public, anon, authenticated;
grant execute on function public.onboarding_email_candidates(boolean) to service_role;

-- Per stage: sends, and accounts that reached the stage's next milestone in the window after the send.
create view admin_onboarding_stage_outcomes as
select l.stage,
  count(*)::int as sent,
  count(*) filter (where case l.stage
    when 'aircraft' then exists (select 1 from aircraft a where a.owner_id = l.user_id and not a.is_demo
                                 and a.created_at between l.sent_at and l.sent_at + interval '72 hours')
    when 'logbooks' then exists (select 1 from page pg join aircraft a on a.id = pg.aircraft_id where a.owner_id = l.user_id
                                 and pg.created_at between l.sent_at and l.sent_at + interval '72 hours')
    when 'extract' then exists (select 1 from page pg join aircraft a on a.id = pg.aircraft_id where a.owner_id = l.user_id
                                and pg.extraction_status = 'extracted' and pg.updated_at between l.sent_at and l.sent_at + interval '72 hours')
    when 'review' then exists (select 1 from log_entry e join aircraft a on a.id = e.aircraft_id where a.owner_id = l.user_id
                               and e.owner_confirmed and e.updated_at between l.sent_at and l.sent_at + interval '72 hours')
    when 'success' then exists (select 1 from aircraft a where a.owner_id = l.user_id and not a.is_demo
                                and a.status_ready_at between l.sent_at and l.sent_at + interval '72 hours')
    -- preferences keep no timestamp: "reminders are on now" is the closest honest reading.
    when 'reminders_off' then coalesce((select (p.preferences->>'notify_due')::boolean from profile p where p.id = l.user_id), false)
    when 'annual_handoff' then exists (select 1 from record_room r join aircraft a on a.id = r.aircraft_id where a.owner_id = l.user_id
                                       and r.created_at between l.sent_at and l.sent_at + interval '14 days')
  end)::int as reached_next,
  case l.stage
    when 'aircraft' then 'added an aircraft within 72 h'
    when 'logbooks' then 'uploaded a page within 72 h'
    when 'extract' then 'a page read within 72 h'
    when 'review' then 'confirmed an entry within 72 h'
    when 'success' then 'Status ready within 72 h'
    when 'reminders_off' then 'reminders on now'
    when 'annual_handoff' then 'made a record room within 14 days'
  end as next_milestone,
  max(l.sent_at) as last_sent_at
from onboarding_email_log l
where l.sent_at is not null
group by l.stage;

revoke all on admin_onboarding_stage_outcomes from public, anon, authenticated;
grant select on admin_onboarding_stage_outcomes to service_role;
