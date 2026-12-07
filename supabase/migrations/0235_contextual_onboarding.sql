-- Contextual first-page email guards. No campaign is activated by this migration.
-- Before enabling a relaunch, preview candidates and configure quiet_until privately.
alter table public.profile
  add column last_product_email_at timestamptz,
  add column onboarding_suppressed_at timestamptz;
alter table public.onboarding_email_campaign
  add column quiet_until timestamptz,
  add column relaunch_starts_at timestamptz;
-- These controls are service-only, just like the existing campaign and send ledger.
alter table public.onboarding_email_log drop constraint onboarding_email_log_stage_check;
alter table public.onboarding_email_log add constraint onboarding_email_log_stage_check
  check (stage in ('aircraft', 'logbooks', 'extract', 'review', 'success', 'reminders_off', 'annual_handoff', 'relaunch'));
drop function public.onboarding_email_candidates(boolean);
create function public.onboarding_email_candidates(p_preview boolean default false, p_ignore_claim uuid default null)
returns table(user_id uuid, email text, full_name text, unsubscribe_token uuid, stage text, is_catchup boolean, aircraft_id uuid, tail_number text, next_step text, reader_status text)
language sql stable security definer set search_path = public as $$
  with progress as (
    select p.id, p.email, p.full_name, p.onboarding_unsubscribe_token,
      p.created_at, p.created_at < campaign.launched_at as catchup, campaign.relaunch_starts_at,
      coalesce((p.preferences->>'notify_due')::boolean, false) as reminders_on,
      first_aircraft.id as first_id, first_aircraft.tail_number as first_tail,
      first_aircraft.created_at as first_created,
      pending_aircraft.id as pending_id, pending_aircraft.tail_number as pending_tail,
      unextracted_aircraft.extraction_status as reader_status,
      unextracted_aircraft.id as unextracted_id, unextracted_aircraft.tail_number as unextracted_tail,
      ready_aircraft.id as ready_id, ready_aircraft.tail_number as ready_tail,
      annual_aircraft.id as annual_id, annual_aircraft.tail_number as annual_tail,
      exists (
        select 1 from public.aircraft a join public.page pg on pg.aircraft_id = a.id
        where a.owner_id = p.id and not a.is_demo
      ) as has_page,
      exists (
        select 1 from public.aircraft a join public.log_entry e on e.aircraft_id = a.id
          and e.replaced_by_entry_id is null and e.authored_superseded_by is null
        where a.owner_id = p.id and not a.is_demo
      ) as has_entry,
      exists (
        select 1 from public.aircraft a join public.log_entry e on e.aircraft_id = a.id
          and e.replaced_by_entry_id is null and e.authored_superseded_by is null
        where a.owner_id = p.id and not a.is_demo and e.owner_confirmed
      ) as has_confirmed
    from public.profile p
    join auth.users u on u.id = p.id and u.email_confirmed_at is not null and lower(u.email) = lower(p.email)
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
        and e.replaced_by_entry_id is null and e.authored_superseded_by is null
      where a.owner_id = p.id and not a.is_demo
        and pg.extraction_status = 'extracted'
        and pg.updated_at <= now() - interval '24 hours'
      order by pg.updated_at, pg.id limit 1
    ) pending_aircraft on true
    left join lateral (
      select a.id, a.tail_number, pg.extraction_status from public.aircraft a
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
      and p.email is not null and p.onboarding_suppressed_at is null
      and (p_ignore_claim is null or p.id = (select user_id from public.onboarding_email_log where id = p_ignore_claim))
      and (campaign.quiet_until is null or campaign.quiet_until <= now())
      and (p.last_product_email_at is null or p.last_product_email_at <= now() - interval '7 days')
  ),
  logged as (
    select l.user_id,
      array_agg(l.stage) as stages,
      bool_or(l.is_catchup) as had_catchup,
      count(*) filter (where l.stage not in ('success', 'reminders_off', 'annual_handoff', 'relaunch')) as setup_sent,
      bool_or(l.sent_at is null or l.sent_at > now() - interval '3 days') as recent
    from public.onboarding_email_log l
    where p_ignore_claim is null or l.id <> p_ignore_claim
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
      and (chosen.stage = 'success' or coalesce(logged.setup_sent, 0) < 3)
      and not coalesce(logged.recent, false)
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
  relaunch as (
    select progress.id, 'relaunch'::text as stage, false as catchup,
      case when progress.pending_id is not null then progress.pending_id
        when progress.unextracted_id is not null then progress.unextracted_id else progress.first_id end as aircraft_id,
      case when progress.pending_id is not null then progress.pending_tail
        when progress.unextracted_id is not null then progress.unextracted_tail else progress.first_tail end as tail
    from progress left join logged on logged.user_id = progress.id
    where progress.relaunch_starts_at <= now() and progress.relaunch_starts_at > now() - interval '14 days'
      and progress.created_at < progress.relaunch_starts_at - interval '7 days'
      and not progress.has_confirmed
      and (progress.first_id is null or (not progress.has_page and not progress.has_entry)
        or progress.pending_id is not null or progress.unextracted_id is not null)
      and not ('relaunch' = any(coalesce(logged.stages, '{}')))
      and not coalesce(logged.recent, false)
  ),
  chosen as (
    select distinct on (c.id) c.*
    from (select setup.*, 0 as prio from setup union all select lifecycle.*, 1 from lifecycle union all select relaunch.*, 2 from relaunch) c
    order by c.id, c.prio
  )
  select progress.id, progress.email, progress.full_name, progress.onboarding_unsubscribe_token,
    chosen.stage, chosen.catchup, chosen.aircraft_id, chosen.tail,
    case when chosen.stage <> 'relaunch' then chosen.stage
      when progress.pending_id is not null then 'review'
      when progress.unextracted_id is not null then 'extract'
      when progress.first_id is null then 'aircraft' else 'logbooks' end, progress.reader_status
  from progress
  join chosen on chosen.id = progress.id;
$$;
revoke all on function public.onboarding_email_candidates(boolean, uuid) from public, anon, authenticated;
grant execute on function public.onboarding_email_candidates(boolean, uuid) to service_role;

