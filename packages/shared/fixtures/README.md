# Shared rule fixtures

Input JSON → expected output JSON for the rules the server owns and the phones
mirror offline (09-data-and-api.md §3, §3.12; 13-build-plan.md §2 item 3). The
TypeScript server, the web client and the Kotlin Multiplatform core
(`apps/core`) all run every file here and must match it byte for byte.
(09 names this folder `packages/core/fixtures`; 13 moved it here.)

## Contract

- Files are **generated** from the TypeScript implementation, never written by
  hand. A test fails when a committed fixture is stale, as with the tokens.
  Two files are the exception and are written by hand: `oracle.json` (spec
  examples) and `manifest.json` (the rule map), described below.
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

## Parity checks (TST-07)

- **Whole body, both ways.** Every case in the due files carries `full`, the whole
  StatusBody, next to its readable `expected` view. `DueFixturesTest.kt` compares
  `full` (and `expected` where it is a whole body: `plan-date`, the snapshot) in
  both directions: a field added, dropped or changed on one side only fails. A
  missing key equals `null` (TypeScript drops `undefined`, Kotlin writes `null`).
- **Version.** Each file's `algoVersion` must equal the engine's `ALGO_VERSION` on
  both sides; bump it with any rule change.
- **Fuzz.** `due-fuzz.json.gz`: about 2,000 seeded random inputs
  (`scripts/due-fuzz.ts`, seed in the file) with the whole body and, for inputs
  with `_plan`, the Plan ahead result. Stored gzipped (about 13 MB of JSON), one case
  per line, nulls dropped. The Kotlin build unpacks it (`unpackFixtures` task) for the
  Android host and iOS simulator tests. To see the TypeScript side of a failing case:
  `cd apps/web && node --import tsx ../../packages/shared/scripts/build-due-fixtures.ts --case "fuzz 20261128#17"`.
- **Oracle.** `oracle.json`: the worked examples of 09 §3 and 12 §4 with expected
  values written by hand from the spec, checked by `apps/web/test/due-oracle.test.ts`
  and `DueOracleTest.kt`. It breaks the golden-master loop: a rule bug in the
  TypeScript engine would regenerate the other files, but not this one.
- **Manifest.** `manifest.json` maps every rule of 09 §3.1–3.11 and each item of
  §3.12 to the fixtures (or, for server-only rules, the tests) that cover it, with
  minimum case counts. `apps/web/test/fixture-manifest.test.ts` and
  `DueFixturesTest.kt` fail when a file is missing or too thin.
- **Mutation catalogue.** `mutations.json` is the server's push catalogue
  (`lib/sync/mutations.ts` MUTATIONS). The Kotlin build generates
  `MutationCatalogue.kt` from it (`generateMutationCatalogue`), and `MutationsTest`
  re-reads it at run time.
- **v1 differential.** `apps/web/test/status-differential.test.ts` runs every input
  through the v1 adapter (`lib/due/v1.ts`, zero divergence required: which items are
  listed, worked out from the rows; urgency and dates; API hours on the meter face; the
  summary) and the legacy `lib/status.ts` (kept for the Capacitor app). Legacy
  divergences are reported by reason both ways (items only the engine tracks too), and a
  second pass on the reading reconciler's meters reports meter-only differences.

## Status

- Due engine (phase 1): `due-*.json`, `status-thresholds.json`, `projection.json`,
  `verdict.json` from `scripts/build-due-fixtures.ts`.
- Visits (phase 4): `visits.json` (09 §3.5 suggested visits and §4.3 VisitView, with the
  unconfirmed-gate cases) from the same script. Phones mirror the grouping too (09 §8 question 2).
- Visit at risk (09 §3.12 item 6): `visit-risk.json`, planned visits whose week is after an item's
  first date, from the same script.
- Snapshot (09 §7): `snapshot-N734DM-2026-11-18.json`, the whole body for the demo aircraft on the
  reference day (verdict, 11 items, 2 suggested visits).
- Plan ahead (phase 5): `plan-date.json` (09 §3.3 meter on a date, §4.4) from the same script. Each `input`
  carries `_plan: { date, hoursPerWeek }` (null = the rate in use); the status under it is computed with Plan
  ahead's visit options (24 months, up to 6). `expected` is the §4.4 body. Run by `DueFixturesTest.kt` via `PlanDate.kt`.
- Mark done (NAT-03, 06 M-STATUS-06/07): `mark-done.json` from `scripts/build-markdone-fixtures.ts` (the rules in
  `apps/web/src/lib/due/markDone.ts`): per case the refusal, or the `mx.complete` payload, its outbox label and the
  item computeStatus shows after the server's write. Run by `apps/web/test/mark-done.test.ts` (which also sends the
  payload through the server's write path) and `MarkDoneFixturesTest.kt`.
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
