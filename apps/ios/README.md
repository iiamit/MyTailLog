# MyTailLog for iPhone and iPad

The native SwiftUI app for direction D (spec: `docs/redesign/handoff`, especially 05 and 06). iOS/iPadOS 18.0+, Swift 6, SwiftUI + Observation. Bundle id `com.mytaillog.app` (the same as the Capacitor app it replaces), widgets `com.mytaillog.app.widgets`.

Building and uploading a release: [`docs/release-ios.md`](../../docs/release-ios.md) (or `scripts/release.sh` once the Mac is set up).

What it covers: sign-in; Status with the Verdict, line ahead, due groups, item detail and Plan ahead; Logbooks with the map, books, pages, entries and the review queue and desk; Capture (page camera, flights and tach); Maintenance, Aircraft and Documents; Share (record rooms, people, PDFs); offline with a mirror and an outbox; notifications, widgets, a Live Activity for reading, App Intents and Spotlight. On iPad, the binder Rail with two leaves.

## Generate, build, test
The Xcode project is generated from `project.yml` and is not committed.

```sh
brew install xcodegen            # once
(cd apps/core && ./gradlew :framework:assembleMyTailLogCoreXCFramework)   # the KMP core the app links (about 3 min)
cd apps/ios
xcodegen generate                # writes MyTailLog.xcodeproj, the Info.plists and entitlements
xcodebuild test -scheme MyTailLog -destination 'platform=iOS Simulator,name=iPhone 17'
xcodebuild build -scheme MyTailLog -destination 'platform=iOS Simulator,name=iPad Pro 11-inch (M5)'
```
Re-run `xcodegen generate` after adding or removing files. Tests use Swift Testing (`MyTailLogTests`, hosted in the app so the bundled fonts are registered). `MyTailLogTests/Fixtures/status-n734dm.json` is a real snapshot, the same file as Android's test resource; `map-n734dm.json`, `gap-evidence-n734dm.json` and `review-n734dm.json` are the demo aircraft's map, a gap's evidence and its pages and unconfirmed entries. `BooksTests` also runs `packages/shared/fixtures/map-layout*.json` in place. `RootFlowUITests` launch the real app with `MTL_UI_TEST_ROOT=ok` (or `conflict`; add `MTL_UI_TEST_ROOT_RESET=1` to start signed out): in Debug builds every request, including the core's sync session, is answered by the in-app stub `App/HermeticBackend.swift`, so sign in by code, offline Mark done and conflict flows run without a server or a test account. CI runs the tests on an iPhone and an iPad with the release Xcode (`scripts/xcode-version.sh`, `scripts/ci-simulators.sh`). The simulator build and tests need a few GB of disk; delete `~/Library/Developer/Xcode/DerivedData/MyTailLog-*` afterwards.

## Configuration
- **Debug** reads `Config/Debug.xcconfig`: the TEST Supabase project and its publishable key (public by design), and `API_HOST`, the TEST app API.
- **Release** reads `Config/Release.xcconfig`, which includes `Config/Release.local.xcconfig` (git-ignored; values in [`docs/release-ios.md`](../../docs/release-ios.md)). A build with empty values stops with an error.
- The host has no scheme because `//` starts a comment in xcconfig files; the app adds `https://`.

## Sign-in (05 §8)
- **Apple:** native `SignInWithAppleButton` with a SHA-256 nonce, then `POST /auth/v1/token?grant_type=id_token`. Needs the Sign in with Apple capability on the App ID and `com.mytaillog.app` in the Supabase Apple provider's client IDs.
- **Google:** `ASWebAuthenticationSession` on `/auth/v1/authorize?provider=google` with PKCE, returning to `com.mytaillog.app://auth/callback` (URL scheme in `project.yml`), then `grant_type=pkce`. No Google SDK.
- **Email link and code:** one `/auth/v1/otp` email sent with a PKCE challenge and `redirect_to=https://mytaillog.com/app/auth/callback`. The link opens the app as a Universal Link (`applinks:mytaillog.com`; the AASA file is `apps/web/src/app/.well-known/apple-app-site-association/route.ts`) and is exchanged with the verifier kept in the Keychain. A link without that verifier asks for the code from the same email. The code goes to `/auth/v1/verify`.
- **Password:** sign in (`grant_type=password`), create an account (`/signup`), reset by a code from `/recover` then `PUT /user`.
- These complete only where the Supabase project has the provider and redirect URLs; the TEST project has password and email only.
- **Sign out** asks first when the outbox holds unsent changes or pages ("Sync now" or "Delete them and sign out").
- **Settings** (06 M-SYS-02, `Shell/SettingsScreen.swift`) is a sheet from the account menu, the tail-line switcher and the iPad rail (and `/app/settings` links, Cmd-comma): sign-in methods (read-only; connecting Apple or Google is on the website), Appearance, Notifications and Reminders, storage with Clear cached pages and the page cache limit, Sync now, Rebuild from the server, help, licences and Copy diagnostics. Clear cached pages and the limit work on page images (`PageCache`) only; the aircraft list, Status snapshots and Logbooks maps in `Cache/` stay for offline use. Rebuild is off while the update gate is up and drops nothing until the server's first page is in hand. Delete my account sends an owner whose account has MyTailLog-signed entries (409 `signed_entries`) to support@mytaillog.com. The 06 "Keep a full offline copy" switch is not in 2.0.
- **Delete my account** explains what goes, names unsent work (sync first or accept it goes too), works online only, needs the word "delete", and calls `POST /api/account/delete`; only a 2xx wipes the phone, the same way sign-out does.
- **Notifications** (05 §10, `Platform/PushActions.swift`): the app registers the DUE, DUE_MANY, VISIT and PAGES_READ categories the server names. Mark done (opens the item), Open the page, Review and Plan the visit open the app; Remind me in a week and Remind me Friday queue `reminder.snooze` in the outbox in the background, offline too, and replace the notification with "Reminder moved to Nov 25."; Later dismisses. A silent push, or an alert with `content-available`, starts a pull. Registration sends `appVersion`, `locale` and `timeZone`. Permission is never asked at session start: the primer (06 M-SYS-04) appears once the first tracked item exists, and Reminders offers **Turn on reminders** until the system has asked.
- **minAppVersion** (05 §6.8): a pull whose `minAppVersion` is above `CFBundleShortVersionString` stops uploads and pushes and shows "Update MyTailLog to keep syncing" with "Keep working offline".
- **Photos** that upload (pages, squawk photos, document and inbox photos) go through `Capture/PhotoDownscale.swift`: upright, long edge at most 4096 px and under 40 MP, JPEG with no metadata (no GPS), under the byte cap (core `PhotoLimits`).

## Where things come from
- **Tokens:** `MyTailLog/DesignSystem/Tokens.swift` is generated from `packages/shared/tokens/tokens.json` by `node packages/shared/scripts/build-tokens.mjs` (from the repo root). Never edit it by hand. `Section.swift` maps sections to their token colours; `Typography.swift` maps phone type roles to the bundled fonts with Dynamic Type (`relativeTo:`), tabular figures and Bold Text.
- **Fonts:** `MyTailLog/Resources/Fonts`, copies of `apps/web/src/app/fonts/LibreFranklin.ttf` and `Literata.ttf` (SIL OFL, licences beside them), registered through `UIAppFonts`.
- **Icons:** Lucide 0.469 glyphs as template SVGs in `Assets.xcassets/Icons`, written by `node apps/ios/scripts/build-icons.mjs` (needs `apps/web/node_modules`, or `LUCIDE_ICONS=<dir>`).
- **Shared core:** the app links `MyTailLogCore.xcframework` (release build, from `apps/core/framework/build/XCFrameworks`; static, so `-lsqlite3` for SQLDelight). Four files import it: `Offline/OfflineStore.swift` (mirror, outbox, sync and search), `Offline/PageImageCache.swift` (the page cache's rules), `Core/MapLayoutBridge.swift` (the map layout, so the phone draws exactly what Android draws) and `Status/PlanText.swift` (Plan ahead's dates).

## Data
- **Status:** `Status/StatusAPI.swift` lists the aircraft through PostgREST under RLS and fetches `GET /api/aircraft/{id}/status`. The server's snapshot is the authority; the app never works out what is due. The last snapshot is kept on the phone (`Offline/StatusOffline.swift`), so Status opens offline. Wording is a port of Android's `StatusText.kt`; change both together.
- **Offline:** `Offline/OfflineStore.swift` holds `mirror.db` and `outbox.db` per user through the core's `SyncEngine` (sync v2), the pages waiting to upload, and when sync runs. Capture, Maintenance, Aircraft and Documents write to the outbox, so they work without signal. Page images go through `Offline/PageImageCache.swift` (`Cache/thumbs`, `Cache/pages`; an actor, so its disk work stays off the main thread) with the core's `PageCacheIndex` rules: thumbnails and pages cited by what is due are backfilled after each pull and kept; other pages are kept on first view and evicted least recently viewed first over the ceiling (1 GB by default, `CacheCeiling`, which Settings writes). Images of pages that left the mirror (access ended) are deleted after the next pull. The full offline copy (background `URLSession`) is not built on iOS yet.
- **Search and Ask:** `Search/SearchAsk.swift` (06 M-ASK-01), opened from the search square on top-level headers or ⌘K. Results come from the mirror's search index in the core, so they work offline; Ask goes to `/api/aircraft/{id}/ask` and shows the server's 30-question allowance. Spotlight still indexes only confirmed entries and tracked items.
- **Logbooks:** books, pages and entries come from the mirror once it has synced; the map comes from the server and its last copy is kept for offline. Review writes (`entry.confirm`, `entry.update`, `entry.delete`, `page.review`, `gap.setStatus`) go through the outbox like Capture and Maintenance, with the row's `updated_at` as `base`: sent at once with signal, queued on the phone without it and sent on reconnect; Undo takes back writes that never left the phone. Viewers and the demo get no write controls.
- **Mark done** (M-STATUS-06/07, `Status/MarkDoneScreens.swift`): date, meter prefilled from the latest reading, the new due from the core's preview (`OfflineStore.markDonePreview`), Save queues `mx.complete` through the outbox (`OfflineStore.markDone`), Undo while it is still on the phone; "Logbook entry" links an entry already in the logbooks; a VOR check adds the 14 CFR 91.171(d) place, bearing error, logbook and typed name. Item detail shows the entry's crop and a tappable PageCite that opens the page in the ScanViewer.
- **Not yet:** Select mode and volumes on a book's pages, and the AircraftSwitcher sheet (a menu stands in). Each has a `shortcut:` comment with its trigger.

## Install source (GRO-12)

The heard-about answer is the iPhone's only sign-up source. The App Store's campaign token (`ct=`) and provider token (`pt=`) are reported in App Store Connect's App Analytics and are not readable on the device, so the app sends no store campaign (Android sends Play's install referrer to `POST /api/growth/install-source`). Measure App Store campaign links in App Store Connect.

## Updating from the Capacitor app (05 §29.3)

`OfflineStore.open` looks for the Capacitor build's files (`LegacyImport.swift`): `Documents/mytaillogSQLite.db`, where the SQLite plugin kept it by default (unsent `action_queue` changes and `capture_queue` page scans; `Library/CapacitorDatabase/` is checked second) and `Documents/uploads/` (held documents). It reads them read-only with SQLite and, when anything is unsent, shows "N changes and M pages from the previous version are on this phone." in the OfflineBar and on M-SYS-01, keeping the files. **Upload them** (after the first pull) moves everything into this user's outbox and file jobs through the core's mapping (`apps/core` `LegacyImport.kt`); **Delete them** asks first. The old files are removed once every imported change and file has been accepted or discarded (`Application Support/legacy-import.json` records what was imported), or with the importing user's sign-out. `LegacyImportTests` runs it on the fixture in `packages/shared/fixtures/capacitor`.

## Layout

The iPhone Duo uses the same window-based shell: bottom tabs below 600 pt, a side rail from 600 pt, and the binder when a regular-width window has at least 900 pt. Folding and unfolding resizes the window; SwiftUI and the system animate that transition. The selected aircraft and tab model stay in `RootView` while the shell changes. iPhone landscape is enabled. Review and page grids also follow available width, and the camera uses AVFoundation's rotation coordinator. In Simulator Device Hub, test the cover, unfolded inner display, landscape, and an intermediate window width while navigating Status, Logbooks, and Records. The simulator cannot verify physical camera or display brightness behavior.

```
App/            entry point
Auth/           AuthClient (URLSession to /auth/v1), AuthFlow (PKCE, nonce, return URLs), SessionStore + Keychain, SignInView (M-AUTH-01)
Books/          BooksAPI, BooksModel, BooksLogic, MapData, MapElements, RouteMapView, the map sheets, scans, Logbooks and review screens
Capture/        page camera and pipeline, scan sessions, flights and the tach reader
Core/           CoreBridge and MapLayoutBridge
DesignSystem/   generated Tokens, Section, Typography, Buttons, PhoneChrome, Records (Verdict, StatusMark, TrustMark, PageCite, rows)
Offline/        OfflineStore (mirror, outbox, sync), uploads, the page-image cache, background work, the sync screens
Search/         Search and Ask
Platform/       app links, notifications, App Intents, Spotlight, widget model, the reading Live Activity
Records/        Maintenance, Aircraft and Documents
Share/          record rooms, people and exports
Shell/          TabModel, the phone and tablet shells, landing
Status/         StatusAPI, StatusModel, StatusText, Status and Plan screens, the LineAhead
MyTailLogWidgets/  the widget extension (reads the App Group snapshot only)
```
