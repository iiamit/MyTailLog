-- Shared public-link rate counter (0220, PEN-04): a fixed window per key, one counter for every caller, service role
-- only. Rolls back.
begin;
set local role service_role;
do $$ begin
  assert public_rate_hit('t:a', 3, 60) = 0, 'first hit allowed';
  assert public_rate_hit('t:a', 3, 60) = 0, 'second hit allowed';
  assert public_rate_hit('t:a', 3, 60) = 0, 'third hit allowed';
  -- Not BETWEEN: Postgres expands it into two comparisons and would call the function twice.
  assert public_rate_hit('t:a', 3, 60) > 0, 'fourth hit refused with the seconds to wait';
  assert (select ceil(extract(epoch from (window_start + interval '60 seconds' - clock_timestamp()))) <= 60 from public_rate_counter where key = 't:a'), 'the wait is within the window';
  assert public_rate_hit('t:b', 3, 60) = 0, 'another key has its own window';
  assert (select hits from public_rate_counter where key = 't:a') = 4, 'every hit is counted';
end $$;
-- An elapsed window starts over.
update public_rate_counter set window_start = now() - interval '61 seconds' where key = 't:a';
do $$ begin
  assert public_rate_hit('t:a', 3, 60) = 0, 'a new window allows again';
  assert (select hits from public_rate_counter where key = 't:a') = 1, 'the new window counts from one';
end $$;
do $$ begin
  perform public_rate_hit('t:c', 0, 60);
  raise exception 'a zero limit was accepted';
exception when invalid_parameter_value then null; end $$;
do $$ begin
  perform public_rate_hit('t:c', 1, 0);
  raise exception 'a zero window was accepted';
exception when invalid_parameter_value then null; end $$;
reset role;

insert into auth.users(id,email) values ('02200000-0000-4000-a000-00000000000a','rate@example.test') on conflict (id) do nothing;
set local role authenticated;
set local request.jwt.claims = '{"sub":"02200000-0000-4000-a000-00000000000a","email":"rate@example.test"}';
do $$ begin
  perform public_rate_hit('t:a', 1000, 60);
  raise exception 'a signed-in user called the rate counter';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform 1 from public_rate_counter;
  raise exception 'a signed-in user read the rate counter';
exception when insufficient_privilege then null; end $$;
reset role;
set local role anon;
do $$ begin
  perform public_rate_hit('t:a', 1000, 60);
  raise exception 'an anonymous caller used the rate counter';
exception when insufficient_privilege then null; end $$;
reset role;
rollback;
