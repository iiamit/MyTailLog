# Shared rule fixtures

Input JSON → expected output JSON for the rules the server owns and the phones
mirror offline (09-data-and-api.md §3, §3.12; 13-build-plan.md §2 item 3). The
TypeScript server, the web client and the Kotlin Multiplatform core
(`apps/core`) all run every file here and must match it byte for byte.
(09 names this folder `packages/core/fixtures`; 13 moved it here.)

## Contract

- Files are **generated** from the TypeScript implementation, never written by
  hand. A test fails when a committed fixture is stale, as with the tokens.
- One file per rule: `due-calendar.json`, `due-hours.json`,
  `status-thresholds.json`, `projection.json`, `plan-date.json`,
  `visit-risk.json`, `map-grouping.json`, `map-*.json`, and
  `snapshot-N734DM-2026-11-18.json` (09 §7: verdict, 11 items, 2 suggested
  visits).
- Each file: `{ "rule": "<09 section>", "algoVersion": <int>, "cases": [{ "name", "today", "input", "expected" }] }`.
  `input` uses database row shapes (`snake_case`, as stored; see
  `apps/web/src/lib/database.types.ts`); `expected` uses the API shapes in 09 §4
  (`camelCase` envelopes), for example MapModel (09 §4.6, 10 §2).
- Dates are `YYYY-MM-DD` calendar dates in the owner's time zone
  (`profile.time_zone`, UTC when null; 14-decisions.md K4). Only unconfirmed-gate
  inputs (`trust`) decide what counts (09 §3.1).

## Status

- Due engine (phase 1): `due-*.json`, `status-thresholds.json`, `projection.json`,
  `verdict.json` from `scripts/build-due-fixtures.ts`.
- Visits (phase 4): `visits.json` (09 §3.5 suggested visits and §4.3 VisitView, with the
  unconfirmed-gate cases) from the same script. Phones mirror the grouping too (09 §8 question 2).
- Plan ahead (phase 5): `plan-date.json` (09 §3.3 meter on a date, §4.4) from the same script. Each `input`
  carries `_plan: { date, hoursPerWeek }` (null = the rate in use); the status under it is computed with Plan
  ahead's visit options (24 months, up to 6). `expected` is the §4.4 body. Run by `DueFixturesTest.kt` via `PlanDate.kt`.
- Map (phase 2): from `scripts/build-map-fixtures.ts`, run by
  `apps/web/test/map-fixtures.test.ts` and `apps/core/.../MapFixturesTest.kt`.
  - `map-grouping.json` — stops and interchanges (09 §3.7, the phones' offline subset §3.12 item 7).
  - `map-model.json` — the whole MapModel for the fixture aircraft and the unconfirmed-gate rule case.
    An input may carry `_options` (`from`, `to`, `only`) for the query parameters of 09 §4.6.
  - `map-layout.json` — `input: { model, options }` → positioned primitives; compared within 0.5 units.
  - `map-layout-stress.json` — one 5,000-entry model, `options` is a list and `expected` one layout per entry.
- Sync conflicts (09 §5.5): from `scripts/build-sync-fixtures.ts`, checked by `apps/web/test/sync-fixtures.test.ts`.
  - `sync-columns.json` — not a case file: `{ rule, algoVersion, idKey, nested, columnAlias }`, the payload-key to
    column table of `lib/sync/mutations.ts`. The Kotlin core generates `SyncColumns.kt` from it at build time
    (`apps/core/domain` task `generateSyncColumns`), so the phones never carry a hand-copied alias table.
  - `sync-conflicts.json` — `input: { type, payload, baseRow, serverRow }` → the yours/theirs diff, whether "Keep
    both changes" is offered, the Keep both payload with its `baseFields`, and whether the server accepts it or a
    naive whole-payload re-push. No `today`. Run by `apps/core/sync` `ConflictFixturesTest` (Android host and iOS
    simulator).

The five aircraft of 10 §11 are not given as rows anywhere in the spec, so the
generator builds them from what 09/10/12 say and infers the rest:
N734DM (1978, four books, the 1983–1991 airframe gap, the 2005 engine overhaul,
the three-book annual of Aug 22, 2011, the GTN 650 in 2019, annuals and tach
values made up to fit, an unconfirmed 2026 annual); the hangar's second aircraft
(N4321J, a 2009 Piper scanned from 2022); nothing scanned (books and setup
answers only); a twin (engines and propellers 1 and 2 as `component_ref` L/R,
a second airframe volume); and 5,000 pseudo-random entries over sixty years.
