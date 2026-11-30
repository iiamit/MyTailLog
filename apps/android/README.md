# MyTailLog for Android (native)

Single-activity Jetpack Compose app, direction D (docs/redesign/handoff). Replaces the Capacitor app (`apps/mobile`) in place: same application id, `com.mytaillog.app`. minSdk 29 (Android 10), targetSdk 36.

Version 2.0.0 is on the Play internal track; the version code is the one in `app/build.gradle.kts` (108 at the time of writing), and each upload needs a higher one. Building and uploading a release: [`docs/release-android.md`](../../docs/release-android.md).

| Module | Holds |
|---|---|
| `:app` | `MainActivity`, sign-in (every method in 05 §8.2 except passkeys, below), sign-out, the shell: D's PhoneTabBar with one back stack per tab on phones, the binder Rail with a list-detail scaffold from 700dp |
| `:core-design` | Generated tokens, `MyTailLogTheme` (colours through `LocalMyTailLogColors`, light and dark following the system, Material 3 roles mapped per 01 §11, Libre Franklin and Literata), the double `focusRing()`, the no-ripple `StateLayerIndication` (8% hover, 14% pressed), Lucide icons, phone components (PhoneHeader, PhoneTabBar, PhoneLeaf, PhoneRow, AddButton, SectionIcon), Rail, DButton |
| `com.mytaillog.core:*` | The Kotlin Multiplatform core in `../core`, built from source through `includeBuild("../core")` |

## Build, test, run

Needs JDK 21 (`JAVA_HOME`) and the Android SDK with platform 36 (`ANDROID_HOME`).

```sh
cd apps/android
./gradlew :app:testDebugUnitTest :core-design:testDebugUnitTest   # unit + Robolectric tests
./gradlew :app:assembleDebug                                      # app/build/outputs/apk/debug/app-debug.apk
./gradlew :core:sync:allTests                                     # the core, through the composite build
```

On an emulator:

```sh
$ANDROID_HOME/emulator/emulator -avd <name> &       # create one in Android Studio's Device Manager, API 29+
./gradlew :app:installDebug
adb shell am start -n com.mytaillog.app/.MainActivity
./gradlew :app:connectedDebugAndroidTest           # device smoke tests (src/androidTest): links, WorkManager, widgets, ATF
```

CI's `android-emulator` job runs the device smoke tests on API 29 and 35 nightly and on PRs that touch `apps/android` or `apps/core`. The accessibility test uses Compose's ATF integration, which needs API 34 or later, so it is skipped on older emulators.

The installed Capacitor build has the same id; uninstall it first (`adb uninstall com.mytaillog.app`) because the signing keys differ.

## Supabase config

`BuildConfig.SUPABASE_URL` / `SUPABASE_KEY`:
- **debug** points at the TEST project (`https://arpirbajxbrjbkldteaz.supabase.co`, publishable key in `app/build.gradle.kts`).
- **release** has no default. Pass `-Pmytaillog.supabaseUrl=… -Pmytaillog.supabaseKey=… -Pmytaillog.apiUrl=…` (or put them in `~/.gradle/gradle.properties`); `preReleaseBuild` fails without them.

`BuildConfig.API_URL` is the web app that serves `/api/*`: debug uses `https://mfb-test.mytaillog.com` (deployed against the TEST project).

## Status (06 M-STATUS-01, 02, 05, 08; T-STATUS-01)

`StatusViewModel` reads the aircraft list through PostgREST (role from `owner_id`, `aircraft_share`, `is_demo`) and `GET /api/aircraft/{id}/status`, the server's snapshot (09 §3.12), through `core:api`'s `StatusApi`; the last snapshot is kept on the phone for offline (below). Wording per row is in `StatusText.kt` (unit-tested against a live sample in `app/src/test/resources/status-n734dm.json`); the Verdict comes from the server. Mark done (M-STATUS-06/07, `MarkDone.kt`) is on the item sheet and the tablet's detail leaf: the core builds `mx.complete` and the new-due preview, the change goes through the outbox, Undo while it is on the phone, "Logbook entry" links an entry already in the logbooks, and a VOR check adds the 14 CFR 91.171(d) fields. PageCite and the entry's crop open the cited entry or page in the Logbooks viewers (`status/sourceentry`, `status/sourcepage`). Not yet: the AircraftSwitcher sheet (a menu stands in).

The session is stored in DataStore, encrypted with a Tink AES-256-GCM key held in Android Keystore (05 §8.1). `Account` refreshes it under one lock when it expires within a minute (on every return to the foreground and on `accessToken()`); a refresh token the server refuses signs out with "You've been signed out. Sign in again to keep syncing."

## Capture and offline (06 M-SCAN-01..03, M-FLIGHT-02/03, M-SYS-01, §1.3)

`OfflineStore` opens `filesDir/{userId}/mirror.db` and `outbox.db` through `core:sync`'s `SyncEngine`, keeps captured pages in `outbox/pages` and thumbnails in `cache/thumbs`. `SyncWorker` (WorkManager, network constraint, expedited, dataSync foreground "Uploading 2 pages to N734DM", hourly periodic) uploads held pages by signed URL first, then pushes and pulls. `page.register` is queued only once the page is in storage and its scan's `batch.create` is queued, so killing the app at any point loses nothing; a scan the app died during is finished on the next launch. Status and the aircraft list fall back to the last server copy offline; Logbooks writes that can't reach the server go to the outbox.

Page images go through `PageImageCache` (`cache/thumbs` and `cache/pages`, named `{pageId}@{version}.jpg`), with the core's `PageCacheIndex` rules: thumbnails always kept, pages cited by what is due pinned, other page images least-recently-viewed first over the ceiling (1 GB by default, `PrefsCacheSettings`, which Settings writes). After each sync `OfflineCopyWorker` deletes images of pages that left the mirror (access ended), then backfills missing thumbnails and cited pages (any network); for an aircraft with "Keep a full offline copy" on, it saves every page on an unmetered network while charging. Search and Ask (06 M-ASK-01) opens from the search square on top-level headers or Ctrl+K: results come from the mirror's search index (works offline), Ask goes to `/api/aircraft/{id}/ask` with the server's 30-question allowance. AppSearch (system search) is not built yet.

The page camera is CameraX with our own edge finder (`PageFinder`: Otsu threshold, largest bright region, four corners) and `Matrix.setPolyToPoly` to flatten, not OpenCV (its AAR is 112 MB and can't run in JVM tests). ML Kit's Document Scanner is the fallback; ML Kit text recognition (bundled, about 11 MB per ABI) reads the page's dates for "Lands in 1984, inside the airframe gap" and the tach. `LiveCaptureTest` runs the upload path against the test server when `MTL_QA_USER` names the QA account's JSON.

## Updating from the Capacitor app (05 §29.3)

On opening the signed-in user's store, `LegacyImportFlow` (`LegacyCapacitorImport.kt`) looks for the Capacitor build's files: `databases/mytaillogSQLite.db` (unsent `action_queue` changes and `capture_queue` page scans) and `files/uploads/` (held documents). It reads them read-only and, when anything is unsent, shows "N changes and M pages from the previous version are on this phone." in the OfflineBar and on M-SYS-01, keeping the files. **Upload them** (after the first pull) moves everything into this user's outbox and file jobs through the core's mapping (`apps/core` `LegacyImport.kt`); **Delete them** asks first. The old files are removed once every imported change and file has been accepted or discarded (`files/legacy-import.json` records what was imported), or with the importing user's sign-out. `LegacyCapacitorImportTest` runs it on the fixture in `packages/shared/fixtures/capacitor`.

## Maintenance, Aircraft and Documents (06 M-MAINT-01..07, M-AIRCRAFT-01..06, M-DOCS-01..03, M-FLIGHT-01/03/04/05)

Every screen reads this phone's mirror (`OfflineStore.records`: typed tables plus the raw `unknown_record` rows of component, document, oil, W&B and the rest) with the outbox laid over it (`overlay` in `Records.kt`), so a change made offline shows at once with "On this phone". Writes go through `OfflineStore.change`/`delete` as sync v2 mutations (squawk.*, ad.*, mx.*, component.*, proposals.*, wb.*, reading.*, meterReset.*, oil.*, document.*, timeCheck.dismiss). Squawk photos and documents are file jobs (`squawk_photo`, `document`): the sync run uploads them after the push, a photo only once its squawk is on the server, then pushes `squawkPhoto.create` (it waits on the file). Online only, disabled with the reason offline: Find ADs (the Federal Register, queried from the phone like the browser does), mechanic links, the logbook scans for completions and equipment, time checks, aircraft details (PostgREST, owner RLS). Tablet: list in the left leaf, the detail in the right (`TabletRecords`). `LiveRecordsTest` runs the writes against the test server when `MTL_QA_USER` is set.

## Plan and share (06 M-STATUS-03/04, T-STATUS-02, M-SHARE-01..03)

Plan ahead (`PlanScreens.kt`) runs core's `planDate` on the status snapshot, so it works offline; the 24-month visits come from `GET …/visits?horizonMonths=24` when there is signal. `PlanScale` draws the 24-month horizon with the first six months at double scale (14 D5); the DateScrubber drags, taps and steps a week at a time under TalkBack (`setProgress`). Visits: dashed caps on both line-aheads and rows on Status; booking, changing and cancelling queue `visit.create`/`visit.update`/`visit.setStatus` (and `provider.upsert` for a new shop), sending the list makes a 30-day link (`POST …/visits/{id}/send`) and opens the share sheet. Share (`ShareScreens.kt`): who it is for, a preview, what the room holds, `POST …/record-rooms`, the link with its QR (ZXing, white in dark mode too, full screen at full brightness), the open log, extend and revoke; people through PostgREST `aircraft_share` (owner RLS); the summary and dossier PDFs and the due-list CSV. All of Share is online only and says so; the last room list is kept under `filesDir/{user}/rooms/` so QR and copy work offline. `LiveShareTest` makes, opens anonymously, counts and revokes a room on N734QA, checks plan parity against `POST …/plan`, and books, sends and cancels a visit through the outbox.

## Platform (05 §5.5, §10–13; 06 M-SYS-05, 07, 08)

One route table (`AppLinks.kt`) takes notification deep links (`mytaillog://aircraft/{id}/…`), `https://mytaillog.com/app/a/{id}/…` App Links, widget taps, launcher shortcuts and App Actions (`res/xml/shortcuts.xml`, `OPEN_APP_FEATURE`) to a section and screen; hardware-keyboard chords (Ctrl+1…6, Ctrl+Shift+F, Ctrl+R, Ctrl+,, Esc) go through the same landing and are listed under Meta+/. Widgets (`Widgets.kt`, Glance): Line ahead (4×2, resizable) and Next item (2×2) read `filesDir/widget/current.json`, written when Status loads and cleared on sign-out; day counts move with the date, refreshed hourly by `SyncWorker`. Reading progress: the server sends FCM data pushes per batch (`reading_progress` on "Reading progress", `reading_done` on "Pages read" with **Review the 2** and **Later**); while the app is on screen `ReadingWorker` also polls the reading queue. Both draw into one notification slot per batch, so a batch never shows two notes, and no foreground service is used for reading. Settings › Notifications reads `GET /api/me/notifications`; Settings › Reminders edits `/api/me/preferences` like the web, with this phone's switch and **Send a test**. Tablets: back closes the right leaf, then Plan ahead, then returns to Status; Status's list-detail goes single-pane below 840dp.

**Settings** (06 M-SYS-02, `SettingsScreen.kt`) opens from the aircraft switcher, the tablet rail's foot and `/app/settings` links: sign-in methods (read-only; connecting Apple or Google is on the website), Match system / Light / Dark (`AppSettings`), storage with Clear cached pages and the page cache limit (`DiskCache`: page images and uploaded pages' thumbnails only; `cache/snapshots` and `cache/books` stay for offline Hangar and Status), Sync now, Rebuild from the server (off while the update gate is up), help, licences, Copy diagnostics, Sign out and **Delete my account** (unsent-work guard, online only, type "delete", `POST /api/account/delete`, then the sign-out wipe; a 409 `signed_entries` answer sends the owner to support@mytaillog.com). The 06 "Keep a full offline copy" switch is not in 2.0. A pull whose `minAppVersion` is above `versionName` stops uploads and pushes and shows "Update MyTailLog to keep syncing" with "Keep working offline". Every uploaded photo goes through `PhotoDownscale` (upright, long edge 4096 px, under 40 MP, no EXIF, under the byte cap).

**Pushes** (`PushActions.kt`) are data messages naming their `kind`, `channel_id` and `category`, so the app draws them on their own channel with their actions: **Mark done** (opens the item), **Remind me in a week**, **Open the page**, **Review**, **Plan the visit**, **Remind me Friday**. Remind me runs in `PushActionReceiver` (not exported), which queues `reminder.snooze` in the outbox, so it works offline, and changes the note to "Reminder moved to Nov 25." A silent `sync` push starts a pull.

**Reminders and FCM.** The app registers its FCM token with `POST /api/push` (platform `android`, with `appVersion`, `locale` and `timeZone`) on sign-in and removes it on sign-out or when "Reminders on this phone" is off. It needs the Firebase Android app's values: drop the project's `google-services.json` (package `com.mytaillog.app`) in `app/` (git-ignored), or pass `-Pmytaillog.firebaseAppId`, `firebaseApiKey`, `firebaseProjectId`, `firebaseSenderId`. Without them the app builds and Reminders says "this build has no FCM settings". The server sends with `FIREBASE_PROJECT_ID` (or `GOOGLE_CLOUD_PROJECT`) and a Google identity allowed to call FCM (`api/push/fcm.ts`).

**Install source (GRO-12).** After the first sign-in the app reads Play's install referrer once (Google's `installreferrer` client, no analytics or ads SDK and no device identifier) and sends its `utm_source`, `utm_medium` and `utm_campaign` to `POST /api/growth/install-source`. The server records them on `profile.signup_source` only for an account under a day old whose source is still empty, so the admin sources table shows store campaign links (`https://play.google.com/store/apps/details?id=com.mytaillog.app&referrer=utm_source%3D…%26utm_campaign%3D…`). Organic installs send nothing. `InstallSource.kt`; parsing in core `InstallSourceApi.kt`.

## Sign-in (05 §8, 06 M-AUTH-01)

| Method | How | Returns by |
|---|---|---|
| Apple | Supabase OAuth (PKCE) in a Custom Tab | `com.mytaillog.app://auth/callback` |
| Google | Credential Manager `GetSignInWithGoogleOption` → ID token + nonce → `grant_type=id_token`. No Google account on the device, or no client ID: the same OAuth Custom Tab as Apple | — / custom scheme |
| Email link and code | One `/otp` email with a PKCE challenge. The code is typed; the link is a verified App Link. A link with no verifier on this phone shows "Enter the 6-digit code from the same email" | `https://mytaillog.com/app/auth/callback` |
| Password | "Use a password instead": sign in, create an account (name, 8+ characters), reset by emailed code | — |
| Passkeys | Not built (needs server WebAuthn) | — |

Sign out: Aircraft › Settings (tablet: the Aircraft leaf) › **Sign out**, confirmed, revokes the refresh token if online and forgets the session.

Config this code needs (Apple and Google are configured in the **production** Supabase project only):
- `-Pmytaillog.googleWebClientId=<id>.apps.googleusercontent.com`: the Google Cloud **Web** client ID set on Supabase's Google provider. Also create an **Android** OAuth client in the same Google Cloud project for `com.mytaillog.app` with the SHA-1 of each signing key (debug, upload, Play app signing), and add the Web client ID to the provider's Authorized Client IDs. Without the property, Google uses the Custom Tab.
- Supabase › Auth › URL configuration › Redirect URLs: `com.mytaillog.app://auth/callback` and `https://mytaillog.com/app/auth/callback` (both projects).
- The Magic Link and Confirm signup email templates must carry `{{ .Token }}` as well as `{{ .ConfirmationURL }}`; Reset password must carry `{{ .Token }}`.
- `https://mytaillog.com/.well-known/assetlinks.json` with `delegate_permission/common.handle_all_urls` for `com.mytaillog.app` and the SHA-256 of each signing key, or the email link opens the browser instead of the app.

## Tokens and fonts

`core-design/src/main/kotlin/com/mytaillog/design/Tokens.kt` is generated from `packages/shared/tokens/tokens.json`. Never edit it by hand:

```sh
node packages/shared/scripts/build-tokens.mjs           # regenerate CSS, Swift and Kotlin
node packages/shared/scripts/build-tokens.mjs --check   # CI: fail if stale
```

Fonts in `core-design/src/main/res/font/` are copies of `apps/web/src/app/fonts/LibreFranklin.ttf` and `Literata.ttf` (variable, SIL OFL; licences in `core-design/src/main/assets/licenses/`).

### Owner workspace visual checks

The debug-only `OwnerWorkspacePreviewActivity` renders the real shell and native
owner-record screens with fictional, deterministic data. Its HTTP client is a
mock: it needs no account and sends no requests to a backend. It is excluded from
release APKs along with its fixtures and mock engine.

On the build Mac, install the debug APK, then run this for each phone and tablet
emulator (use a capture directory outside the checkout):

```sh
bash scripts/owner-workspace-visuals.sh emulator-5554 /tmp/mtl-owner-phone
bash scripts/owner-workspace-visuals.sh emulator-5556 /tmp/mtl-owner-tablet
```

The sweep captures engine history, document inbox, ownership costs and annual
preparation in portrait and both landscape rotations, plus offline, error,
viewer-permission, dark-theme and enlarged-text states. Review the PNGs together
with their accessibility trees. Rotation, text size and night mode are restored
afterward. These captures check native layout; backend behavior is covered by
the API/transaction tests and live testing against the test project.

For interactive inspection of a single screen:

```sh
adb -s emulator-5554 shell am start -n com.mytaillog.app/.OwnerWorkspacePreviewActivity --es screen engine
```

Use `inbox`, `expenses` or `annual` for the other screens. Optional boolean extras
`offline`, `error`, and `viewer` exercise the corresponding recovery/access state.
