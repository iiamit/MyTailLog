# Deploy prerequisites

What a MyTailLog environment (production or test) needs outside the code. The general deploy steps are in the root [README](../README.md#deploy-firebase-app-hosting--supabase); the phone releases are in [release-ios.md](release-ios.md) and [release-android.md](release-android.md).

## Signed upload URLs (GCS)

With `STORAGE_BACKEND=gcs`, the phones' page uploads (`POST /api/aircraft/{id}/uploads`) hand out V4 signed URLs. On App Hosting there is no key file, so the client library signs through `iam.serviceAccounts.signBlob` as the runtime service account.

The App Hosting runtime service account needs **Service Account Token Creator** (`roles/iam.serviceAccountTokenCreator`) **on itself**, in every project that uses GCS (production included):

```sh
SA=<runtime service account email>
gcloud iam service-accounts add-iam-policy-binding "$SA" \
  --project <project-id> \
  --member "serviceAccount:$SA" \
  --role roles/iam.serviceAccountTokenCreator
```

Without it, every phone upload fails. The API logs the signer's error (`[uploads] couldn't sign an upload URL ...`) and answers the phone with `{ code: "upload_unavailable" }` and "Couldn't prepare the upload. It will try again."

## Cloud Scheduler jobs

Three jobs, each its own job so a slow one never starves another:

| Job | Schedule | Does |
|---|---|---|
| `POST https://<host>/api/cron/daily` | once a day | MyFlightBook hours sync, reminder email and push, setup emails, renewing the public sample record room |
| `POST https://<host>/api/cron/backup` | once a day (nightly) | Scheduled backups to Dropbox and Google Drive that are due |
| `POST https://<host>/api/cron/reader` | every minute (`* * * * *`) | The reader: reads queued pages, and retries pages that waited for the AI allowance |

For all three:
- HTTP method **POST**, header `Authorization: Bearer <CRON_SECRET>` (the App Hosting secret of the same name).
- **Auth header: None.** An OIDC or OAuth token would replace the `Authorization` header, and the route would answer 401.

For the **minute reader**, keep Cloud Run's request timeout at **300s** and set
its Scheduler attempt deadline to **330s**. The worker stops admitting work at
230s, cancels upstream work at 250s and allows cleanup until 270s. The caller
must outlast the server so it does not retry while that server is still working.
Set both **retry count 0** and **maximum retry duration 0s**: setting only the
count to zero still allows retries when the duration is positive. The next
minute's invocation resumes persisted work; claims and leases must remain safe
under at-least-once delivery.

Read/check the existing reader job without printing its authentication headers:

```sh
# Set GOOGLE_OAUTH_ACCESS_TOKEN privately to a short-lived operator access token.
python3 scripts/configure-reader-scheduler.py --project <project-id> \
  --location <scheduler-region> --job <reader-job-name>
# Apply the policy only after the matching worker build is serving traffic:
python3 scripts/configure-reader-scheduler.py --project <project-id> \
  --location <scheduler-region> --job <reader-job-name> --apply
```

The tool refuses a different endpoint or schedule, updates only the deadline
and two retry fields, and reads the job back. It verifies that the existing
schedule, time zone, authentication headers and backoff settings are preserved.
It does not change the daily or backup jobs. Their caller deadlines must also
cover their server work; an application route's `maxDuration` is only a hosting
hint, so verify the actual Cloud Run timeout after deployment.

`python3 scripts/test-reader-scheduler.py` checks this policy offline, including
its margins against the worker and route constants. Network calls must observe
the worker's abort signal; loop time checks alone cannot stop an in-flight call.

Without the reader job, pages upload and then wait in "Waiting to be read" forever.

Three more jobs run on GitHub Actions and need `CRON_SECRET` as a repository secret: the ADS-B sweep (`.github/workflows/adsb-sweep.yml`, calls `/api/cron/adsb`; OpenSky blocks Google Cloud egress, so it can't run from Cloud Run), onboarding email (`.github/workflows/onboarding-emails.yml`, `/api/cron/onboarding`) and the nightly gap pass (`.github/workflows/gaps-nightly.yml`, 03:00 UTC, calls `POST /api/cron/gaps` until it answers `next: null`; it re-runs logbook gap detection for every aircraft).

## Encryption keys

`ENCRYPTION_KEY` is the master secret for everything the server stores encrypted: MyFlightBook and backup tokens, users' own AI keys, OAuth client secrets and the copyable record room and mechanic link tokens. Each purpose uses its own key derived from the master (HKDF-SHA256), and every new value is written as `v2:<kid>:...`, where the kid names the master that sealed it. Values written before this change (`v1:`) still decrypt and are rewritten on their next save.

| Variable | Required | What it is |
|---|---|---|
| `ENCRYPTION_KEY` | yes | The current master, `openssl rand -base64 32` |
| `ENCRYPTION_KEY_ID` | no (default `k1`) | The current master's id, 1 to 16 letters, digits, `-` or `_` |
| `ENCRYPTION_KEYS_PREVIOUS` | only during a rotation | Retired masters, decrypt only, as `kid:secret` pairs separated by commas |

To rotate: create the new secret, set it as `ENCRYPTION_KEY` with a new `ENCRYPTION_KEY_ID` (for example `k2`), and put the old pair in `ENCRYPTION_KEYS_PREVIOUS` (`k1:<old secret>`). Deploy. Old values keep decrypting and new writes use `k2`. Remove the old pair only after nothing sealed under `k1` remains. Store all three as App Hosting secrets, never as plain values.

## OAuth cookie secret

`OIDC_COOKIE_SECRET` is **required** for the OAuth provider (`/api/oidc/*`). It signs the provider's interaction and session cookies. It no longer falls back to `ENCRYPTION_KEY`: when it is missing, shorter than 32 characters or equal to `ENCRYPTION_KEY`, the OAuth routes answer 503 and log why, and the rest of the app is unaffected. To rotate it, put the new value first and keep the old one after a comma until existing sessions expire.

Provision once per project before deploying the release that requires it:

```sh
firebase apphosting:secrets:set OIDC_COOKIE_SECRET --project <project-id>        # production
firebase apphosting:secrets:set MFB_TEST_OIDC_COOKIE_SECRET --project <project-id> # test backend
```

Use a separate `openssl rand -base64 32` value in each environment. Both App Hosting configurations map this secret; create it before deployment because App Hosting rejects a missing secret. For local development, add a value to `.env.local`.

The secret mappings are a release gate, enforced by `apps/web/test/apphosting-oidc-secret.test.mjs`. Do not remove or comment them out: OAuth, including MyFlightBook, requires them.

## Public sample record room

`/sample-room` (linked from the home page and `/demo`) redirects to a read-only buyer's record room on the demo aircraft N734DM, so visitors can see what an owner sends a buyer or an IA. Set it up once per project with `apps/web/scripts/seed-sample-room.ts` (its header lists the environment it needs). It creates the system account, can give it ownership of the demo aircraft (`--assign-owner`), records the aircraft in `app_setting.sample_room_aircraft` and makes the first room. The daily job then makes a new room when the live one has under 30 days left of its 180, and revokes the old one. Until the script has run, `/sample-room` sends visitors to `/demo`.

## Shared AI budget alerts

Each request that meets the shared AI ceiling logs a line containing `"event":"ai_cap_hit"`. A Cloud Logging log-based alert on that text is the operator alert. The Admin page lists the days the ceiling was hit and when. To also get one email on the first hit of each UTC day, set `AI_CAP_ALERT_EMAIL`. For launch week, `AI_LAUNCH_DAILY_USD` and `AI_LAUNCH_UNTIL` (both required) raise the ceiling until that date. See the comments in `apps/web/apphosting.yaml`.

## Onboarding email exclusions

`ONBOARDING_EXCLUDE_EMAILS` keeps real people who aren't customers (the team, partners, your own test accounts) out of the onboarding emails. It's a comma-separated list, empty by default. An entry that starts with `@` excludes a whole domain and its subdomains; any other entry excludes that exact address. Matching ignores case and spaces. For example: `you@yourdomain.example, partner@club.example, @yourdomain.example`.

The code already skips admins (in SQL), `@mytaillog.com`, `@example.com`, `@localhost`, common Gmail typos, and local parts with `test`, `demo`, `e2e` or `qa` (`apps/web/src/lib/onboardingEmails.ts`). Anything personal belongs in this variable, not in the source: the repository is public.

Keep the list out of git as well. Store it as an App Hosting secret, then reference it from `apphosting.yaml` (or `apphosting.mfb_test.yaml`) by name only:

```sh
firebase apphosting:secrets:set ONBOARDING_EXCLUDE_EMAILS --project <project-id>
```

```yaml
  - variable: ONBOARDING_EXCLUDE_EMAILS
    secret: ONBOARDING_EXCLUDE_EMAILS
    availability:
      - RUNTIME
```

Create the secret before adding the reference, because a deploy that references a missing secret fails. Set it before the next onboarding run (`.github/workflows/onboarding-emails.yml`, started by hand). Without it, only the generic rules above apply.

## App links: `assetlinks.json` and the AASA

Both are served by the web app as static routes, so they deploy with it:

- `https://mytaillog.com/.well-known/assetlinks.json` (`apps/web/src/app/.well-known/assetlinks.json/route.ts`): Android App Links for `com.mytaillog.app`, with the SHA-256 of **Play's app signing key**. Add a fingerprint here if the app is ever signed by another key Android should trust.
- `https://mytaillog.com/.well-known/apple-app-site-association` (`apps/web/src/app/.well-known/apple-app-site-association/route.ts`): Universal Links for `38Z53C8X48.com.mytaillog.app`, paths `/app/auth/callback` and `/app/a/*`. Apple fetches it from the apex domain with no redirect, so `mytaillog.com` must answer it directly.

Email sign-in links on the phones depend on both. Android checks at install time; see [release-android.md](release-android.md#5-app-links) for re-verifying.

## Migrations: one file at a time

Apply each new file in `supabase/migrations/` on its own, in order, to test first and then production, and check the result before the next one. Never paste several files into one run: a failure part-way leaves the schema between two files with no record of which ran. Apply a migration before deploying code that uses it; enum-adding migrations in particular must land first. Two current cases: `0126_logbook_gap_unique.sql` must be applied before the web build that upserts gaps on its unique key, or every gap insert fails (logged as `[gaps] refresh insert failed`) until it lands; `0123` (the `hours_reading.oauth_client_id` column) must land before the build whose hours:write API writes it, and `0127` validates 0123's check in its own transaction. Details in [`supabase/README.md`](../supabase/README.md).

Before and after each release's migrations, run the drift check against that project (`python scripts/migration-drift.py --project-ref <ref> --through <last file>`, with a personal access token in `SUPABASE_ACCESS_TOKEN`): it fails when a repository file is missing from the project's migration history or the project records a file the repository doesn't have. After 0131 the change-log prune and receipt expiry stay off until you set their `sync_retention` flags ([`supabase/README.md`](../supabase/README.md#notes-for-01280134)).

### Migrations 0130 and 0131: pre-build the big indexes

Required on any project with real data (test and production). Inside a migration, a plain `CREATE INDEX` holds a SHARE lock on its table until the file commits. Every synced write inserts into `change_log`, so building its indexes inside 0130 or 0131 would stall every synced write for the length of the builds. Build these five first, one statement at a time, **outside a transaction** (psql in its default autocommit mode, or the SQL editor with one statement per run; several statements sent together run as one transaction and `CONCURRENTLY` refuses):

```sql
create index concurrently if not exists change_log_owner_seq_idx on public.change_log (owner_id, seq) where owner_id is not null;
create index concurrently if not exists change_log_row_seq_idx on public.change_log (row_id, seq);
create index concurrently if not exists page_duplicate_of_idx on public.page (duplicate_of_page_id) where duplicate_of_page_id is not null;
create index concurrently if not exists log_entry_supersedes_idx on public.log_entry (supersedes_entry_id) where supersedes_entry_id is not null;
create index concurrently if not exists log_entry_authored_superseded_by_idx on public.log_entry (authored_superseded_by) where authored_superseded_by is not null;
```

A `CONCURRENTLY` build that fails or is cancelled leaves an **invalid** index under the same name, and `if not exists` would then skip it, while 0130 still drops the old `change_log_owner_idx`. So before applying 0130 and 0131, check that all five exist and are valid:

```sql
select c.relname, i.indisvalid
  from pg_index i join pg_class c on c.oid = i.indexrelid
 where c.relname in ('change_log_owner_seq_idx', 'change_log_row_seq_idx', 'page_duplicate_of_idx',
                     'log_entry_supersedes_idx', 'log_entry_authored_superseded_by_idx');
```

Expect five rows, all `true`. For any row that says `false`, run `drop index concurrently public.<name>;` and its `create index concurrently` statement again, then re-check. Only then apply 0130 and 0131; they find the indexes and build only the small tables' ones.

Migrations 0128 to 0134 set `lock_timeout` to 5 seconds. If one fails with `canceling statement due to lock timeout`, a long transaction held the table; nothing was applied, so wait for it to finish and run the same file again.

Apply 0131 before the web build whose daily job calls `prune_retention()`. If the build ships first, the job logs that the function is missing and falls back to the old two-year view-log trim until 0131 lands.

### Migrations 0133 and 0134: deploy the RPC callers before closing direct writes

On an existing deployment, use an expand-and-contract rollout:

1. Apply through 0132 and `0132a_prepare_link_and_sync_rpcs.sql`, plus the additive 0150–0152 migrations. Leave **0133 and 0134 pending**. The preparation file adds the replacement functions without changing table grants or policies, so the old web revision can still revoke mechanic links and resolve sync conflicts.
2. Deploy the web build that calls `revoke_mechanic_link()` and `resolve_sync_conflict()`. Verify that the new revision serves all traffic and the old requests have drained.
3. Apply 0133 and then 0134, one file at a time. They close direct writes while the deployed API uses the prepared functions. Check the migration history again; both must be recorded before calling the release complete.

A fresh database can apply all files in filename order. On a live database, do not apply the lockdown before its callers deploy, and do not roll back to a web build that uses direct writes after the lockdown.

### Migrations 0165, 0195–0200 and 0200a: lifecycle emails and the public sample

1. Apply 0165, 0195, 0196, 0198–0200 and 0200a. Leave **0197 pending** on a live environment: it introduces email stages that the previous server cannot render.
2. Deploy the server that supports `reminders_off` and `annual_handoff`, verify all traffic reaches it, and let old requests drain. The native apps also need its `POST /api/aircraft/{id}/setup` route before release.
3. Apply 0197, verify the onboarding exclusions and preview the candidates. The next scheduled run can send the annual handoff once per eligible account with a non-demo aircraft's annual due within 60 days; opt-outs and the three-day email spacing still apply.
4. Run `apps/web/scripts/seed-sample-room.ts` once per environment with that deployment's encryption key. Verify the selected aircraft is the public demo before using `--assign-owner`; confirm `/sample-room` opens its read-only room without signing in.

0200a enforces the existing boolean contract for reminder preferences, so a malformed direct profile write cannot stop the lifecycle query. Existing preferences must already be boolean, null or absent; check before applying.

After 0197, do not roll back to a server that cannot render the new email stages.

## The new design: `UI_V2_DEFAULT`

`UI_V2_DEFAULT` in `apps/web/apphosting.yaml` is the cut-over switch for the new web design (direction D, `apps/web/src/app/v2`).

- `"off"`: everyone sees the current design unless they chose the new one with **Try the new design**. Production is set this way today.
- Unset (or any other value): the new design is the default for everyone who hasn't chosen. The test backend runs this way.
- A browser's own choice (the `mtl_ui` cookie, set by "Try the new design" or "Switch back") always wins over the default (`apps/web/src/lib/uiV2.ts`).

Cutting over is a one-line change in `apphosting.yaml` and a deploy; switching back is the same in reverse. Pages the new design doesn't cover keep rendering the current design either way.

## Push

- **iOS:** APNs with the production environment. Set `APNS_ENV=production` (also the default when unset); `sandbox` only for builds run from Xcode. TestFlight and App Store builds register production tokens. See `apps/web/src/app/api/push/apns.ts`.
- **Android:** FCM through `FIREBASE_PROJECT_ID` (or `GOOGLE_CLOUD_PROJECT`) and a Google identity allowed to send FCM messages (`apps/web/src/app/api/push/fcm.ts`).
