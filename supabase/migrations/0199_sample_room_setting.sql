-- ===========================================================================
-- 0199 — Let app_setting name the public sample room's aircraft (GRO-06).
--
-- app_setting held one setting, shared_ai_provider, and its value check allowed
-- only that setting's values. The sample record room (apps/web/src/lib/sampleRoom.ts)
-- reads the aircraft to keep it on from `sample_room_aircraft`, an aircraft id.
-- Each key now has its own rule; any other key is refused. NOT VALID: a row the
-- old check let through under some other key is left alone rather than failing
-- the migration; new writes are checked.
-- ===========================================================================

alter table app_setting drop constraint app_setting_value_check;
alter table app_setting add constraint app_setting_value_check check (
  (key = 'shared_ai_provider' and value in ('anthropic', 'openai', 'disabled'))
  or (key = 'sample_room_aircraft' and value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
) not valid;
