# MyTailLog core (Kotlin Multiplatform)

The shared, UI-free core of the native apps (docs/redesign/handoff/05-mobile-architecture.md §4.2). Compiled to an Android library (consumed by `apps/android` as a composite build) and to `MyTailLogCore.xcframework` for `apps/ios`.

| Module | Holds |
|---|---|
| `:domain` | Wire types of the sync protocol (`SyncChange`, `PullPage`, `Mutation`, `PushResult`) and the mutation catalogue mirrored from `apps/web/src/lib/sync/mutations.ts`; ports of the web's due engine (`due/DueEngine.kt`, `due/PlanDate.kt`) and map (`map/MapModel.kt`, `map/MapLayout.kt`), held to the web by the shared fixtures |
| `:api` | Ktor client: `AskApi` (06 M-ASK-01, the web's `/api/aircraft/{id}/ask` with its allowance), `BooksApi` (Logbooks reads, paged past PostgREST's 1,000-row limit, and their writes), `StatusApi`, `AuthApi` (Supabase Auth: email code and link with PKCE, password, ID token, PKCE code exchange, refresh, sign-out, the OAuth authorize URL) and `HttpSyncApi` (sync protocol v2: `GET /api/sync/v2/pull` (with `aircraftId` for one aircraft's history), `GET /api/sync/v2/access`, `POST /api/sync/v2/push`, `POST /api/sync/v2/conflicts/{id}`, Bearer token injected by the platform) |
| `:db` | SQLDelight, two databases per signed-in user: `MirrorDatabase` (`mirror.db`, server truth, rebuildable) and `OutboxDatabase` (`outbox.db`, unsent work, never rebuildable). Mirror: typed tables for aircraft, logbook, page, log_entry, maintenance_item, ad_compliance, item_completion, logbook_gap, hours_reading, scan_batch, squawk, aircraft_status_snapshot (query columns + `_raw` + `_seq`, listed in `MirrorTables`), `unknown_record` for the rest; `SearchIndex` (in-app search over entries, tracked items, ADs, documents, squawks and equipment: FTS5, falling back to FTS4 or LIKE where the platform SQLite lacks it, kept current as rows land) and `PageCacheIndex` (the offline page-image cache's LRU and pinning rules; the apps do the file IO). Outbox: `mutation` (conflict records included), `file_job`, `activity` |
| `:sync` | `SyncEngine`: pull from the stored cursor (410 rebuilds the mirror, outbox kept); the outbox: enqueue, push oldest first per aircraft in hundreds, one change per row per request, dependencies on changes and file jobs, backoff, refusals cascade to dependents; conflicts block later changes to the row until the owner picks Keep mine / Keep both / Take theirs / Discard (`Conflicts` three-way diff with the server's column aliases from the generated `SyncColumns`; Keep both sends `baseFields` and the server re-checks it, and always re-sends the `SyncColumns.ALWAYS_SEND` keys the server would otherwise default; an offline Take theirs report waits in `conflict_report`); access changes on every sync (`/sync/v2/access`: a lost aircraft is purged and its unsent work refused, a new one is pulled from cursor 0; the refusal can't be undone, so it relies on `/access` returning the caller's complete aircraft list, never a capped page); sync line counts |
| `:framework` | Umbrella that exports the four modules as one Apple framework |

Targets: `android` (minSdk 29), `iosArm64`, `iosSimulatorArm64`.

## Build and test

Needs JDK 21 and the Android SDK (`ANDROID_HOME`); the XCFramework and iOS tests need Xcode.

```sh
cd apps/core
./gradlew check                                   # Android host tests + iOS simulator tests, all modules
./gradlew :domain:allTests                        # one module
./gradlew :framework:assembleMyTailLogCoreXCFramework
# → framework/build/XCFrameworks/release/MyTailLogCore.xcframework (and debug/)
```

From `apps/android` the same modules are addressable as `:core:<module>:…` (for example `./gradlew :core:sync:allTests`).

## Fixtures

`packages/shared/fixtures/*.json` are the conformance vectors generated from the TypeScript implementation (13-build-plan.md §2.3). `:domain`'s `FixturesTest` reads every file there and fails on invalid JSON; `DueFixturesTest` and `MapFixturesTest` run the due, plan and map cases against the Kotlin ports, so a change to the web's rules that isn't ported fails here. The absolute path is generated into the test source set at build time (`generateFixturesDir`), so Android host and iOS simulator tests read the same files. `due-fuzz.json.gz` (about 2,000 seeded cases) is unpacked by `unpackFixtures`; `DueFixturesTest` compares whole bodies both ways and checks each file's `algoVersion`, `DueOracleTest` runs the hand-written spec examples in `oracle.json`, and `MutationCatalogue.kt` is generated from `mutations.json` (`generateMutationCatalogue`). See `packages/shared/fixtures/README.md`.

## Not here

The file transfer itself is platform code (WorkManager on Android, URLSession background uploads on iOS). Not built: system search (Spotlight beyond entries and items, Android AppSearch) and SKIE (Swift calls the core's plain Objective-C API).

## The Capacitor import (05 §29.3)

`:sync`'s `LegacyImport.kt` holds what both apps share for owners updating from the Capacitor build (apps/mobile): where its files are (`LegacyCapacitor`: `mytaillogSQLite.db` in iOS `Documents/` (the SQLite plugin's default, since apps/mobile never set `iosDatabaseLocation`; `Library/CapacitorDatabase/` is checked second) or Android `databases/`, held documents in `uploads/`), the SQL that reads `action_queue` and `capture_queue`, the mapping of each old change to an outbox change (`LegacyImport.mapAction`: the four 1.x types translated as the server's legacy route does, contract rows queued as they are with their id, unknown and online-only types kept as refused with the reason), the grouping of held pages into scans under a stable batch id (so a retried import reuses the same scan), the notice and welcome lines, and `LegacyImporter`, which queues the changes in their original order and says when every imported change and file has been accepted or discarded (`LegacyManifest`), the only time the old files may go. Each app reads the old files with its own SQLite, read-only, and moves the pages and documents into its file jobs. `LegacyFixtureTest` runs it against the synthetic database in `packages/shared/fixtures/capacitor` (`build-fixture.mjs` writes it).
