-- Lifecycle queries cast notify_due to boolean. A direct profile write must not
-- plant a value that stops onboarding emails for every account.
alter table public.profile add constraint profile_notify_due_boolean
  check (
    preferences -> 'notify_due' is null
    or jsonb_typeof(preferences -> 'notify_due') in ('boolean', 'null')
  );
