# Releasing the native 2.0 apps

The checklist for the first store release of the native iOS and Android apps (version 2.0.0, decisions K5, K6, K7 and K11 in `docs/redesign/handoff/14-decisions.md`). The build and upload steps live in [`release-ios.md`](release-ios.md) and [`release-android.md`](release-android.md); this page is the order of work, the gates, the staged rollout with its halt rules, and the public release notes. Store listing text is written separately.

Work top to bottom. Each box is ticked by the person named in the sign-off table at the end.

## 1. Before the first build

- [ ] **Server first.** The web app that serves `/api/sync/v2/*`, `/api/aircraft/{id}/status`, account deletion and the app links (AASA and `assetlinks.json`) is deployed to production, and its migrations have gone through the owner's pipeline. Phones never ship ahead of the routes they call.
- [ ] **`SYNC_MIN_APP_VERSION` is unset** on production, so no phone sees the update gate by accident. It is the lever for later (section 5).
- [ ] **Legacy import remains verified.** The retired Capacitor app is no longer built or released; native upgrades must continue to preserve pending 1.x work.
- [ ] **Versions.** `MARKETING_VERSION` is `2.0.0` for both iOS targets (`apps/ios/project.yml`) and `versionName` is `2.0.0` with a `versionCode` above every code Play has seen (`apps/android/app/build.gradle.kts`). Build numbers continue upward from the Capacitor app's (K11).
- [ ] **Release toolchains.** The build Mac's active Xcode is the version in `apps/ios/project.yml` (`xcodeVersion`); `apps/ios/scripts/release.sh` refuses any other. Android needs JDK 21 and the SDK named in `release-android.md`.

## 2. Gates on the release commit

All of these must be green on the exact commit that is built. "CI" is the `CI` workflow; trigger it with **Run workflow** on the release branch, which runs every job including the release builds.

| Gate | Where | What it proves |
|---|---|---|
| Web, lint, unit and security suites | CI `check`, `dependency-audit` | The server and its authorization matrix |
| Database transactions and schema | CI `database-transactions` | Migrations replay, RLS, `schema.sql` is current |
| Android unit, Robolectric, host and lint | CI `android` | App and shared core on the JVM |
| Android device smoke tests, API 29 and 35 | CI `android-emulator` | Links, WorkManager, widgets, Google's accessibility checks on a real emulator |
| Android release bundle | CI `android-release` | `bundleRelease` with R8, signed by a throwaway key, passes `verify-release.py` |
| iOS on the release Xcode, iPhone and iPad | CI `apple` | Core on the simulator, Swift tests, UI tests including the hermetic real-app flows (`RootFlowUITests`) and the accessibility audit |
| iOS unsigned Release archive | CI `apple`, "Unsigned Release archive" step | Release compiles, links and embeds the widget extension on the release Xcode |
| End-to-end, both web designs | `E2E` workflow | Web journeys the phones depend on |
| Mobile test-backend checks | `Mobile test-backend checks` workflow, run manually | Sign-in, sync, capture and restart against the TEST backend. Needs the `MTL_QA_USER_JSON` secret (`test-release-gates.md`) |

Then, by hand, on the signed release builds:

- [ ] **Optimized Android build** installed from the internal track and exercised against TEST: sign in, sync, restart, offline capture, widgets, background upload (`test-release-gates.md`).
- [ ] **TestFlight build** installed on the device matrix in `05-mobile-architecture.md` §28 (smallest iPhone, a current Pro Max, a base iPad and an iPad Pro) and on the Android devices listed there, including one Android 10 device.
- [ ] **VoiceOver and TalkBack pass**: sign in, Status, Mark done, Logbooks, Settings and account deletion, at the largest text size.
- [ ] **Upgrade in place**: a phone with the Capacitor app and unsent changes installs 2.0; the welcome note counts the changes, they upload, and the old files are removed only afterwards (05 §29.3).
- [ ] **Account deletion** from Settings on both platforms against TEST.

## 3. Tracks before production

1. **Internal**: TestFlight internal testers and Play internal testing. At least two days of daily use by the team, every gate above green.
2. **External / closed**: the current TestFlight beta group and the Play closed track. At least five days, with no open crash or data-loss report.
3. **Production**: the staged rollout below.

## 4. Staged rollout and halt rules

**Android** (`node scripts/play.mjs rollout <pct>`, `release-android.md`): 5, then 20, then 50, then 100 percent. **iOS**: App Store phased release for automatic updates (Apple's seven-day schedule), paused or released to all users by the same rules.

| Step | Minimum hold before the next | Go to the next step when |
|---|---|---|
| 5% | 48 hours | Every check below is clear |
| 20% | 48 hours | Every check below is clear |
| 50% | 72 hours | Every check below is clear |
| 100% | n/a | |

Check before every step, and each day while a step runs:

- Android vitals and Xcode Organizer: crash rate and ANR rate for 2.0.0, against the Capacitor build they replace.
- The production web app's logs for `/api/sync/v2/push` and `/api/sync/v2/pull`: error responses and conflict volume.
- The admin page's **Phone sync: old app and new app** table: v2 users rising and v1 users falling with each step.
- Support email and TestFlight feedback.

**Halt** (Android: `node scripts/play.mjs halt`; iOS: Pause Phased Release) at once, without waiting for the hold to end, when any of these happens:

1. **Any report of lost work**: a change or page made on a phone that never reached the server, or an upgrade that dropped the Capacitor app's unsent changes.
2. **Sign-in or sync broken for a group of owners**: one sign-in method failing, or sync errors for 2.0 clearly above the old app's.
3. **Crashes or ANRs above Google Play's bad-behaviour thresholds** for 2.0.0 (user-perceived crash rate 1.09%, user-perceived ANR rate 0.47%), or clearly above the build being replaced on either store.
4. **Wrong due information**: Status on the phone disagreeing with the web for the same aircraft.
5. **A security or privacy problem** in the new apps.

After a halt: a halted or paused build stays on phones that already have it. Fix forward with a new build (higher build number and version code), take it through internal testing again, and resume the rollout from the step where it stopped. If the problem is a server change the new build can't handle, set `SYNC_MIN_APP_VERSION` on the web app above the broken build: its sync stops with "Update MyTailLog to keep syncing" while writes stay queued on the phone.

## 5. After 100%

- [ ] Retire legacy build dependencies independently of compatibility APIs. Keep the existing legacy import and server endpoints until a separately reviewed deprecation can prove installed clients and pending work are covered. The old/new sync report has been removed from Admin.
- [ ] Release notes and the in-app announcement for 2.0 published.
- [ ] Owners on iOS below 18 or Android below 10 are pointed to the website.

## 6. Release notes (public)

### MyTailLog 2.0

MyTailLog for iPhone, iPad and Android is rebuilt as a native app. Your aircraft, logbooks and records are the same; the new app works without signal and supports dark mode, larger text and screen readers.

- **Status first.** Each aircraft opens on what is due and why, with the source page one tap away.
- **Works offline.** Log flights, add oil, report squawks, mark items done and scan logbook pages without signal; everything uploads when you're back online, and the sync line says what is still on your phone.
- **Mark done** with the VOR check log, including a typed signature.
- **Search your logbooks** on the phone, even offline, and ask questions about them when you have signal.
- **Page images are kept on the phone** for the pages you need, so cited entries open offline.
- **Add an aircraft** and set it up from the phone.
- **Settings** include appearance, reminders, storage, and deleting your account.
- **Widgets** for what's next and the line ahead.

**Still on the website for now** (sign in at mytaillog.com on any browser):

- Writing and signing a logbook entry.
- Managing a logbook's pages: selecting several at once, moving them, and splitting a logbook into volumes.
- Connecting Apple or Google sign-in to your account (the app shows which methods are connected).

**Not in 2.0:** a switch to keep an offline copy of every page image. The app keeps the pages you open and the ones your due items cite.

Phones on iOS below 18 or Android below 10 can't install 2.0. Your records are all on the website, which works in the phone's browser.

If you used the previous app, open 2.0 on the same phone: changes that hadn't uploaded yet are found, counted, and uploaded once you're signed in.

## Sign-off

| Section | Name | Date |
|---|---|---|
| 1. Before the first build | | |
| 2. Gates on the release commit | | |
| 3. Tracks before production | | |
| 4. Each rollout step (5 / 20 / 50 / 100) | | |
| 5. After 100% | | |
