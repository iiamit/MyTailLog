-- ===========================================================================
-- 0200 — Home page to create-account clicks per visit, counted first-party
-- (GRO-10).
--
-- Two daily totals and nothing else: signed-out home page views and clicks on
-- the home page's create-account buttons. No user id, cookie, IP address or
-- user agent is stored, and no third-party script is involved. The web server
-- bumps a counter through bump_public_count (service role only); the ratio is
-- read in /admin from admin_home_cta.
-- ===========================================================================

create table public_page_count (
  day date not null,
  metric text not null check (metric in ('home_view', 'home_create_click')),
  n bigint not null default 0 check (n >= 0),
  primary key (day, metric)
);

alter table public_page_count enable row level security;
revoke all on public_page_count from anon, authenticated;
grant select on public_page_count to service_role;

-- One upsert per event: concurrent bumps on the same day serialize on the row.
create function bump_public_count(p_metric text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public_page_count (day, metric, n)
  values ((now() at time zone 'utc')::date, p_metric, 1)
  on conflict (day, metric) do update set n = public_page_count.n + 1;
$$;

revoke all on function bump_public_count(text) from public, anon, authenticated;
grant execute on function bump_public_count(text) to service_role;

create view admin_home_cta as
select
  day,
  coalesce(sum(n) filter (where metric = 'home_view'), 0)::bigint as home_views,
  coalesce(sum(n) filter (where metric = 'home_create_click'), 0)::bigint as create_clicks
from public_page_count
group by day;

revoke all on admin_home_cta from anon, authenticated;
grant select on admin_home_cta to service_role;
