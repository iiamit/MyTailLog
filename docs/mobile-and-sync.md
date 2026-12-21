# Native apps and offline sync

MyTailLog ships native SwiftUI iOS/iPadOS (`apps/ios`) and Jetpack Compose Android
(`apps/android`) apps, sharing Kotlin Multiplatform rules and sync in `apps/core`.
The Capacitor app, its npm dependencies and release tooling are retired.

## Sync protocol v2

`SyncEngine` in the [core](../apps/core/README.md) uses:

- `GET /api/sync/v2/pull` for changes after a stored cursor, optionally scoped to
  an aircraft. The server reduces each record to its latest state.
- `GET /api/sync/v2/access` for the user's complete aircraft-access list.
- `POST /api/sync/v2/push` for queued mutations with idempotency keys and bases.
- `POST /api/sync/v2/conflicts/{id}` for recorded conflict decisions.

Postgres `change_log` is the ordered feed of inserts, updates and deletes.
Triggers append changes; RLS scopes reads to aircraft the caller may access.
Adding a synced table requires its trigger and a backfill for existing rows.

Each signed-in user has two local databases: `mirror.db` is rebuildable server
truth; `outbox.db` holds unsent changes and file jobs and must never be rebuilt
as a side effect of a resync. A 410 `resync_required` rebuilds the mirror while
retaining the outbox. Access changes purge an inaccessible aircraft's mirror and
refuse its unsent work rather than sending it to an aircraft the user cannot edit.

The server mutation catalogue is `apps/web/src/lib/sync/mutations.ts`; generated
shared fixtures keep the native catalogue and conflict rules in agreement.
Writes delegate to the same `lib/writes` functions as web server actions.
Mutation IDs and the push ledger prevent replaying a lost response from creating
a second write. Viewers may report squawks but cannot make owner/editor changes.
Conflicting updates remain visible until the user resolves them. Keep both is
available only when the server can verify that the changes do not overwrite one
another; no silent last-writer-wins fallback is used.

## Files, authentication and notifications

Page scans and document uploads use platform file jobs: URLSession on iOS and
WorkManager on Android. Metadata sync is separate from file transfer. The native
READMEs describe the page-image cache and offline browsing behavior; a successful
metadata sync does not mean every original scan has been downloaded.

Native requests carry a Supabase bearer session. `createSyncClient` scopes API
reads and writes to that user's RLS permissions. These sessions are separate from
the third-party OAuth tokens accepted by `/api/v1/*`. Each platform securely
persists its session and handles refresh and sign-out.

`POST /api/push` associates a notification token with the signed-in user and a
stable installation ID. A conflicting registration returns `409 token_in_use`;
the apps keep the account signed in, stop retrying that registration, and show an
explanation in Reminders. Installation IDs survive account sign-out but are
excluded from Android backup/device transfer. iOS stores its ID in the Keychain.

Account deletion requires a recent interactive sign-in; a token refresh alone
does not qualify. The server returns `401 reauth_required` when the session must
sign in again and `409 signed_entries` for accounts needing support assistance.

## Upgrades from the retired app

Native read-only import support and the synthetic database in
`packages/shared/fixtures/capacitor` remain intentionally. Owners can still
upgrade an installed 1.x app without losing pending changes, scans or documents.
The import reads the old SQLite/held-file formats without installing Capacitor.
Old files are removed only after imported work is accepted/discarded, or after an
explicit user action. The server's older sync endpoints and accepted push payloads
remain for installed clients and migration compatibility; retiring build tooling
does not revoke those users' sessions or delete their records.

## Build, test and release

Run native builds and simulator tests on the Mac build host. Keep signed-in
visual-QA simulators intact and use disposable devices for first-run permissions.

- [iOS setup and behavior](../apps/ios/README.md)
- [Android setup and behavior](../apps/android/README.md)
- [Shared core and fixture tests](../apps/core/README.md)
- [Mac build setup](remote-build-setup.md)
- [iOS release](release-ios.md) and [Android release](release-android.md)

The web app remains an independent Next.js npm project in `apps/web`. Its
lockfile is the only maintained application npm dependency tree. Native apps use
Gradle/Kotlin and Swift/Xcode; neither native build requires `cap sync` or a Vite
wrapper build.
