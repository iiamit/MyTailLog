-- AI cap events (0198, GRO-13): the first hit of a day returns true and later ones false while counting; only the
-- service role can write or read them. Rolls back.
begin;
set local role service_role;
do $$ begin
  assert record_ai_cap_hit('shared_daily_usd', 20.4, 20), 'the first hit of the day is reported as first';
  assert not record_ai_cap_hit('shared_daily_usd', 20.9, 20), 'a second hit is not first';
  assert not record_ai_cap_hit('shared_daily_usd'), 'a hit without amounts keeps the last ones';
  assert record_ai_cap_hit('user_daily_calls'), 'each kind has its own day';
  assert (select hits from ai_cap_event where kind = 'shared_daily_usd' and day = (now() at time zone 'utc')::date) = 3, 'hits are counted';
  assert (select spent_usd from ai_cap_event where kind = 'shared_daily_usd' and day = (now() at time zone 'utc')::date) = 20.9, 'the last spend is kept';
end $$;
do $$ begin
  perform record_ai_cap_hit('something_else');
  raise exception 'an unknown kind was recorded';
exception when check_violation then null; end $$;
reset role;

insert into auth.users(id,email) values ('01980000-0000-4000-a000-00000000000a','cap@example.test') on conflict (id) do nothing;
set local role authenticated;
set local request.jwt.claims = '{"sub":"01980000-0000-4000-a000-00000000000a","email":"cap@example.test"}';
do $$ begin
  perform record_ai_cap_hit('shared_daily_usd', 0, 0);
  raise exception 'a signed-in user recorded a cap hit';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform 1 from ai_cap_event;
  raise exception 'a signed-in user read cap events';
exception when insufficient_privilege then null; end $$;
reset role;
rollback;
