-- Daily activity is separate from cap-refusal history and the rolling 24-hour budget.
create function public.admin_shared_ai_daily()
returns table(day date, calls bigint, users bigint, cost_usd numeric, last_call_at timestamptz)
language sql stable security invoker
set search_path = public, pg_temp
as $$
  with bounds as (
    select (current_timestamp at time zone 'UTC')::date as today
  ), daily as (
    select (u.created_at at time zone 'UTC')::date as day,
      count(*) as calls, count(distinct u.user_id) as users,
      sum(u.cost_usd) as cost_usd, max(u.created_at) as last_call_at
    from public.ai_usage u cross join bounds b
    where not u.used_own_key
      and u.created_at >= ((b.today - 13)::timestamp at time zone 'UTC')
      and u.created_at < ((b.today + 1)::timestamp at time zone 'UTC')
      and u.route <> '__reserve__'
      and u.model not in ('__reserve__', '__ask_pending__')
    group by 1
  )
  select b.today - n as day, coalesce(d.calls, 0), coalesce(d.users, 0),
    coalesce(d.cost_usd, 0), d.last_call_at
  from bounds b cross join generate_series(0, 13) n
  left join daily d on d.day = b.today - n
  order by day desc;
$$;
revoke all on function public.admin_shared_ai_daily() from public, anon, authenticated;
grant execute on function public.admin_shared_ai_daily() to service_role;
