# MyTailLog

Aircraft logbook digitization & maintenance tracker for piston GA owners — live at **[mytaillog.com](https://mytaillog.com)**.

**Mobile apps:** [iPhone and iPad on the App Store](https://apps.apple.com/us/app/mytaillog/id6795396758) · [Android on Google Play](https://play.google.com/store/apps/details?id=com.mytaillog.app).
Free, open source, and ready for the hangar: sync once to browse records offline,
scan logbook pages, and record updates that upload on the next sync. Use the same
account on the web and in the apps.

The store apps are being replaced by native ones built on the new design: a
SwiftUI app for iPhone and iPad (iOS 18 or later, in TestFlight) and a Jetpack
Compose app for Android (Android 10 or later, in Play internal testing). They
install over the current apps with the same ids.

On the website, you can sign up or sign in with Google, Apple, an email magic
link, or a password. Existing users should sign in with email first and connect
Google or Apple under **Profile → How you sign in** to keep their aircraft and
records in the same account. See [account and sign-in help](https://mytaillog.com/help#profile).

> **This tool is an index and decision-support layer, not the legal record.**
> The physical logbooks remain the system of record per **14 CFR 91.417**.
> MyTailLog does not replace official maintenance records, does not constitute
> an airworthiness determination, and is not a maintenance sign-off. Every
> value it shows is derived from AI extraction or data you entered, and must be
> confirmed against the physical logbook before you rely on it.

## Coming soon: a new view of your aircraft’s records

The new binder design brings **Status, Logbooks, Maintenance, Aircraft,
Documents and Share** into one recognisable workspace. Go from an inspection
that is due to the entry and scanned page behind it, review AI-read fields
beside the scan, or follow years of maintenance on the logbook map. Add actions
open the form for the task you chose, and Ask your logbook is part of the new
web experience. **Try it on the web now:** on a computer, open an aircraft and
choose **Try the new design** in the Account navigation.

The **redesigned native 2.0 apps are coming soon**. This is a sneak peek of
builds currently in iOS TestFlight and Android Play internal testing. The iOS
preview includes **iPhone Duo support**: a compact cover
layout and an unfolded two-pane workspace, with logbook entries opening beside
the map. It adapts to window size and orientation. Duo layout checks use Apple's
simulator; physical-device validation is still needed. The public store links
above currently provide the existing app release.

Your account and aircraft carry across web and mobile. The native previews keep
synced aircraft details and maintenance records on the phone and queue readings,
oil, squawks and scans until reconnection. Managed offline scan downloads are
not yet included in these previews. AI extraction and Ask need a connection.
MyTailLog remains **free and MIT licensed**, with a daily allowance for
shared-key AI reading.

Read [What's new](https://mytaillog.com/whats-new).

## What it is

MyTailLog turns decades of paper airframe / engine / prop / avionics logbooks
into a **searchable, gap-auditable, compliance-forecasting index** — sized for a
single piston GA owner (and the people they share a plane with), not a fleet. You
photograph or upload your logbook pages, AI reads them into structured entries,
and the app tracks inspections, ADs, equipment, weight & balance, and flight
hours — then reminds you before things come due.

## Screenshots

The new design, on the demo aircraft every account gets (a fictional 1978 Cessna
172N). Owners on the web can switch to it with **Try the new design**; it becomes
the default once the cut-over switch is flipped (see [Deploy](#deploy-firebase-app-hosting--supabase)).

**Status**: what the records show is due, with the line ahead and the page behind each item
![Status: three items overdue, the line ahead for each logbook, and the page that last signed an item](apps/web/src/screenshots/v2-status.png)

<details>
<summary><b>More screenshots</b>: review desk · logbook map · entry · hangar · weight &amp; balance</summary>

<br>

**Review desk**: AI reads the page, you check it field by field next to the scan, least certain first
![Review desk: a handwritten airframe page beside the fields read from it](apps/web/src/screenshots/v2-review.png)

**Logbooks map**: every logbook as a line, shop visits as stops, and the gaps where no pages exist
![Logbooks map](apps/web/src/screenshots/v2-map.png)

**Entry**: the words as written, the meters, who signed, and the page it came from
![An entry with its scanned page](apps/web/src/screenshots/v2-entry.png)

**Hangar**: all your aircraft
![Hangar](apps/web/src/screenshots/v2-hangar.png)

**Weight & balance**: revision history and the current empty weight and CG
![Weight and balance](apps/web/src/screenshots/v2-wb.png)

</details>

## Features

The app is organised like a binder with six sections, the same on the web and the
phones:

- **Status**: what's due and overdue by date and hours, the line ahead, Plan ahead,
  and the shop visits that can group items.
- **Logbooks**: the map of every book, pages, entries, the review desk, search and
  Ask.
- **Maintenance**: tracked items, ADs, squawks and the annual.
- **Aircraft**: hours, oil, engine history, ownership costs, equipment and weight & balance.
- **Documents**: a review inbox for incoming PDFs and images, plus registration,
  airworthiness certificate, POH, insurance and the rest, with their expiry dates.
- **Share**: record rooms, people, the maintenance summary, the pre-buy dossier and
  exports.

Every value shows where it came from: read by AI, confirmed by you, or signed by a
mechanic, with the page it's on. Entries read by AI don't count toward Status until
you confirm them.

**Capture → extract → review**
- Identification pages and original-equipment lists produce source-linked details for review without requiring maintenance entries. Aircraft setup reuses confirmed information; historical equipment stays separate from confirmed current installations. See the [logbook review guide](docs/logbook-review.md).
- Camera capture with automatic document edge-detection / deskew / crop, or
  upload scans (PDF / JPEG / PNG). Offline-friendly: pages queue on-device and
  upload when back online.
- Vision-LLM extraction into structured entries (date, hours, work, parts,
  AD/SB refs, signature) with **per-field confidence**; a review screen shows the
  page image beside editable entries and flags low-confidence fields.
- **CSV import** for history you already have as data — one AI pass maps your
  *columns* to fields (no importer per vendor), you confirm the mapping once, and
  every row is converted deterministically in code. Dates are detected from the
  whole column, never guessed. Imported entries land unconfirmed.
- Five logbook types — airframe, engine, prop, avionics, and **Other**.
- **Find duplicates** — flags likely-duplicate scans and entries (by date,
  tach/hobbs, and work text) so re-captures and re-extractions don't pile up.

**"Other" A&P documents (auto-applied)**
- Scan a **Weight & Balance sheet** → it creates a new W&B revision.
- Scan an **AD compliance report** → it becomes the ground truth for your AD
  state, corroborates matching tracked ADs (with a "✓ A&P report" badge), and
  adds any it lists that you weren't tracking.

**Review incoming documents and prepare the annual**
- **Document inbox** — retain the original PDF or image, review AI suggestions,
  then approve its destination: logbook pages, a private invoice expense, dated
  oil samples, or Documents. Logbook entries still require confirmation. Editors
  see their own uploads; the owner sees all; finances remain owner-only.
- **Annual packet** — a current PDF summary, plus an optional ZIP of explicitly
  selected scans and documents and a source index. Missing and unconfirmed
  evidence stays marked. No originals are included by default; this is preparation
  for your IA, not an inspection sign-off.

**Ownership costs**
- Owner-only expenses and reserve estimates, fixed/variable classification,
  source links, and separate totals for each currency. CSV import/export includes
  a [blank template](https://mytaillog.com/templates/expenses.csv) and
  [column guide](https://mytaillog.com/help#expense-csv).
- Cost per hour uses actual spending between verified, increasing readings on
  one meter inside the selected reporting period. The measured dates and hours
  are disclosed; full-period spending totals stay unchanged. No extrapolation,
  ADS-B estimates, or subtraction across meter replacements.
- These workspaces are live in the new web design and included in the native
  2.0 test builds. The redesigned public mobile rollout is still upcoming.
  [User instructions](https://mytaillog.com/help#document-inbox) and
  [first-party API contract](docs/owner-records-api.md).

**Engine health**
- **Engine history and compression** — group historical readings, oil services,
  lab samples and additions by documented engine installation and service period.
  Keep each test’s original reference pressure. Complete engines are separate from
  accessories; uncertain assignments remain in Unassigned records for review.
  Record source-linked compression, overhaul and cylinder-replacement observations.
  [Installation and unassigned-record guidance](https://mytaillog.com/help#engine-history).
- **Oil analysis** — import a lab report (Blackstone, AVLab, …) as a PDF or a
  photo; AI reads every sample in it (wear metals in ppm, oil properties, the
  lab's written comments), and each metal is charted over time against the lab's
  universal average — above it is flagged. Re-importing a report updates in place.
- **Oil consumption** — log each top-off ("added 1.5 qt") with the tach/hobbs and
  MyTailLog charts your **burn rate** (hours per quart) between top-offs — a
  leading engine-health signal, distinct from the lab wear-metal trend.

**Understand & forecast**
- **Ask your logbook** — plain-English questions answered from your entries, with
  the source entries cited.
- **Timeline & search** across all logbooks; **Status** grid (color-coded, at a
  glance); **Maintenance forecast** (Part 91 recurring items, hours- and
  date-based); **AD/SB compliance** with official FAA reference lookup (Federal
  Register + DRS fallback) and **AD discovery** by manufacturer, model, or
  keyword — each candidate listing the models the AD names, with yours
  highlighted; **Installed equipment** reconstructed from the logs;
  **Weight & Balance** history with a stale-since-last-equipment-change flag;
  **Records gap audit**.
- **Squawks** — pilots report in-flight discrepancies (severity + who reported),
  tracked **open** until a mechanic **resolves** them. Anyone with access can
  report (including a shared pilot); editors resolve.

**Flight hours & reminders**
- **MyFlightBook integration** (per-user OAuth) pulls your latest hobbs/tach so
  the forecast reflects real hours — one half of the two-way MFB link (see below).
- A **daily job** auto-syncs hours (once/day) and emails **reminders** before due
  items — annual, oil, ADs, and more, each with a configurable lead time.
- **ADS-B passive hours** — **opt-in per aircraft, off by default.** A daily sweep
  asks the free **OpenSky Network** whether the aircraft flew, sending only its
  public ICAO 24-bit Mode S address (no user data, no track storage). Your own
  records always win: a MyFlightBook sync, a logbook entry or a typed reading
  already accounts for everything up to its date, so it only speaks up about
  flying that no reading covers. It then *suggests* a meter value — pre-filled,
  fully editable, **never auto-written**, and stored as `adsb_estimate`, which is
  never compliance evidence and never feeds a utilization rate.

**Open API & integrations (OAuth 2.1)**
- **MyTailLog is its own OAuth 2.1 Authorization + Resource Server**: other apps
  can read an aircraft's **airworthiness / AD / inspection status, equipment,
  hours, oil, and weight & balance** — **only with the owner's consent**, and
  **read-only except `hours:write`**, which adds meter readings (log entries, scans,
  private inbox uploads and expenses are not exposed by this OAuth API). On the consent screen
  owners choose **all their aircraft** (the default — including any added later,
  so an app keeps working as the fleet grows) or **only the ones they pick**, and
  revoke any app anytime (**Profile → Connected apps**).
- **Self-serve developer portal** (`/developers`) — register public (PKCE) or
  confidential (server-to-server, client-secret) apps, with **RFC 8414 discovery**
  and API docs at `/developers/docs`.
- **Bidirectional MyFlightBook** — MTL pulls your hobbs/tach *from* MFB, and MFB
  (or any consented app) can pull airworthiness *from* MTL. See
  [`docs/mfb-integration.md`](docs/mfb-integration.md).

**AI reading allowance**
- Reading pages and Ask run on the app's shared key by default. Each owner can have
  about **50 pages read in any rolling 24 hours**; each page frees up 24 hours after
  it was read, and pages past the allowance wait in line and are read when it frees
  up. A global daily-$ ceiling bounds total shared spend (both env-tunable).
- For more, owners can **bring their own Anthropic or OpenAI key** (stored
  encrypted) and bill reading to their own account, up to 1,000 reading calls in any
  24 hours. The Profile page shows calls, tokens and estimated cost so far.

**Own your data**
- **Records Vault** — keep the aircraft's permanent records (airworthiness
  certificate, registration, radio station authorization, POH/AFM, W&B, **STCs**,
  337s, 8130-3s, manuals) in one place, alongside the logbook scans.
- A printable **maintenance summary** — one page of status, open squawks, AD/SB
  compliance, upcoming due items, installed equipment and current W&B: the
  document you hand a buyer, an insurer, or an IA at annual. Plus a full
  entry-by-entry records report and CSV exports.
- **Record rooms**: a read-only link for a buyer, mechanic, IA or insurer, no
  account needed. You choose what's in it (the summary, whole logbooks with their
  scans, individual documents); links expire after 7 to 180 days, can be revoked,
  and show how often they were opened.
- A full **`.zip` backup** (records + original scans) you can **re-import**,
  carrying a `README.txt` that documents every file and column in it.
- **Automatic backups to cloud storage you own** — connect **Dropbox** and/or
  **Google Drive** and the same re-importable `.zip` is pushed there on a
  schedule (monthly or quarterly), one archive per aircraft. Connect both and you
  get redundancy across two companies; each destination runs on its own schedule
  and reports its own status. Minimum scopes only — Dropbox **App folder** and
  Google **`drive.file`** mean the app can only ever see files it created, so
  reading the rest of your storage is impossible rather than merely promised
  against. Archives are streamed, never buffered, so size isn't bounded by
  server memory; nothing in your cloud account is ever deleted or overwritten.
- **Sharing** (viewer / contributor), **ownership transfer**, and delete.
- In-app **Help** documenting every feature and how the pieces affect each other,
  and a public **[`/whats-new`](https://mytaillog.com/whats-new)** rendered from
  [`CHANGELOG.md`](./CHANGELOG.md).

## Repository layout

A lightweight monorepo:

- **`apps/web`** — the Next.js app (this is what deploys). **Standalone**: its own
  `package.json`, `package-lock.json`, and `apphosting.yaml`. Firebase App Hosting
  builds it with the backend **root directory set to `apps/web`**. The new design
  lives in `src/app/(v2)` (its own root layout; the proxy rewrites public URLs to
  `/v2/...`), `src/ui` and `src/lib/v2`; the current design in `src/app/(v1)`.
  Unmatched URLs render `src/app/global-not-found.tsx`.
- **`apps/ios`** — the native iPhone and iPad app (SwiftUI); see
  [`apps/ios/README.md`](apps/ios/README.md) and [`docs/release-ios.md`](docs/release-ios.md).
- **`apps/android`** — the native Android app (Jetpack Compose); see
  [`apps/android/README.md`](apps/android/README.md) and [`docs/release-android.md`](docs/release-android.md).
- **`apps/core`** — the Kotlin Multiplatform core both native apps share: sync,
  the on-device mirror and outbox, and ports of the due engine and the map.
- **`apps/mobile`** — the Capacitor app in the stores today, being replaced by the
  native apps; its `scripts/play.mjs` still uploads Android builds to Play.
- **`packages/shared`** — the design tokens and the rule fixtures the web app and
  the native apps must agree on; see [its README](packages/shared/README.md).
- **`supabase/migrations`** — versioned Postgres schema; new migrations are
  applied to test and production through Supabase MCP during releases.
- **`docs/`** — design docs, incl. the [offline sync engine & iOS app](docs/mobile-and-sync.md).

Root `package.json` is a thin runner (`npm --prefix apps/web run <script>`); most
work happens in `apps/web`.

## Architecture

- **Next.js 16 (App Router) + TypeScript + Tailwind** — server components, server
  actions, and route handlers in one deployable unit; a capture PWA (service
  worker + IndexedDB queue) for offline capture.
- **Supabase** — Postgres + Auth. **Row-level security is the enforcement
  boundary**, funneled through a single `has_aircraft_access()` /
  `can_edit_aircraft()` choke point; every table is scoped to the users who own or
  are shared on the aircraft.
- **Blob storage on Google Cloud Storage.** Scanned pages, thumbnails, and
  documents live in a GCS bucket (consolidated onto GCP, off Supabase Storage's
  free-tier egress cap). One abstraction (`apps/web/src/lib/storage.ts`) fronts it;
  bytes serve through RLS-gated app routes (`/api/page/[id]/image`,
  `/api/document/[id]`), never a public CDN. Cutover is a single env flag
  (`STORAGE_BACKEND`), with an admin health-check (`/api/admin/storage-check`).
- **Offline-first sync for the phones.** A self-hosted change feed (`change_log`)
  streams deltas to each phone (`GET /api/sync/v2/pull`); the phone keeps a mirror
  in SQLite and an outbox of unsent work. Captures, readings, oil and squawks
  queue offline and upload later. Offline browsing coverage differs between the
  public apps and native previews; native scan downloads are not yet included.
  Clients surface version conflicts for review. No sync vendor — see
  [`docs/mobile-and-sync.md`](docs/mobile-and-sync.md).
- **Anthropic or OpenAI** — model routing matches cost to the task. Anthropic uses
  `claude-opus-4-8` for images and `claude-haiku-4-5` for text. OpenAI uses
  `gpt-5.6-sol` for handwritten pages, while printed OCR/PDFs and text-only work
  (Q&A, CSV mapping, equipment/maintenance detection) use the much cheaper
  `gpt-5.6-luna`. Capture's handwritten flag selects the OpenAI vision tier;
  unknown pages take the stronger path. Every
  AI route funnels through one gate (`prepareAi`) that resolves the caller's key
  (shared or their own), enforces the caps, and meters usage into a
  **server-authored** `ai_usage` ledger (written only by the service role, so the
  budget guard can't be forged). The per-request key is carried via
  `AsyncLocalStorage`, so no call site needs a key parameter.
- **Secrets encrypted at rest** — third-party credentials (MyFlightBook OAuth
  client secret + tokens) and each user's own Anthropic key are AES-256-GCM
  encrypted (`src/lib/crypto.ts`, `ENCRYPTION_KEY`); RLS isolates them, encryption
  defends against a backup/replica leak. Decryption is server-only; nothing
  sensitive is read back to the browser.
- **OAuth 2.1 provider** — MyTailLog is its own Authorization Server + Resource
  Server (Panva `oidc-provider`, Authorization Code + PKCE), mounted in App Router
  via a Web↔Node bridge. Third-party access to `/api/v1` is **not** protected by
  RLS (an OAuth token isn't a Supabase JWT), so every endpoint authorizes
  explicitly at one choke point (`src/lib/oauth/resource.ts`): token valid → scope
  covers it → aircraft ∈ the owner's grant, then reads via the service client
  **filtered to that aircraft** (a grant for aircraft A can never return B).
  Per-aircraft consent, an audit log, and a per-client rate limit. Confidential
  client secrets are encrypted at rest. Design of record:
  [`docs/oauth-api-plan.md`](docs/oauth-api-plan.md).
- **Defense-in-depth headers** — global CSP, `X-Frame-Options: DENY`, HSTS,
  `nosniff`, Referrer/Permissions policies; the public origin is pinned to
  `NEXT_PUBLIC_SITE_URL` rather than reflected from a request header.
- **All image processing is browser-side** (thumbnails, PDF rasterization, zip
  build/read) — the server never touches image bytes, keeping hosting at ~zero
  marginal cost.
- **Firebase App Hosting** (Cloud Run) for the app, **Cloud Scheduler** for the
  daily, backup and reader jobs, **Resend** for reminder email, and APNs and FCM for
  push.
- **FAA data** comes from the **Federal Register API** (source of truth for
  post-1994 ADs — `src/lib/faa/federalRegister.ts`) with a reverse-engineered
  **DRS fallback** for legacy ADs (`src/lib/faa/drs.ts`). Access model:
  - The **Federal Register** fetch runs **client-side, in the browser**. GPO's
    origin nginx IP-blocks Cloud Run's datacenter egress with a bare `403
    Forbidden` (works from a laptop, fails in prod). The FR API is CORS-enabled
    (`access-control-allow-origin: *`) and our client is isomorphic, so it runs
    from the user's residential IP. Server actions only supply DB inputs
    (`getExploreTargets`) and persist results (`saveAdReference`,
    `trackCandidate`); the module's `user-agent` header is gated to server calls
    (browsers forbid setting it).
  - **DRS** runs **server-side** (`enrichViaDRS`) — `drs.faa.gov` does *not*
    block our egress, and it needs a minted session cookie + browser-like UA
    (see the client header comment). It's a best-effort scraper, not an API.

Data model (Postgres, migrations `supabase/migrations/00*`): `aircraft` →
`logbook` → `page` → `log_entry`, plus `ad_compliance` / `ad_reference`,
`component` / `equipment_proposal`, `maintenance_item`, `weight_balance`,
`scanned_document`, `document`, `oil_analysis_sample`, `aircraft_share`,
`mfb_connection` / `hours_reading`, `adsb_flight`, `reminder_log`, `ai_usage` / `user_ai_key`,
`profile`, and the OAuth-provider tables `oidc_payloads`, `oauth_client`,
`oauth_aircraft_grant`, `oauth_access_log`.

## Costs

Targets **~zero marginal cost**: Firebase App Hosting (scale-to-zero) and Supabase
free tiers cover a personal deployment, and all image work is client-side. The
one metered line item is **LLM calls** — bounded (cents per page for the one-time
backlog, then a trickle) and split so the cheap model does the high-volume text
work. The operator sets an `ANTHROPIC_API_KEY` and/or `OPENAI_API_KEY`, then selects the shared provider in Admin; usage is capped **per user
per day** (`AI_SHARED_USER_DAILY_CALLS`) and by a **global daily-$ ceiling**
(`AI_SHARED_DAILY_USD`), which a time-boxed launch ceiling can replace
(`AI_LAUNCH_DAILY_USD` until `AI_LAUNCH_UNTIL`). Each time a request meets the ceiling
it is logged (`ai_cap_hit`) and counted per day on the Admin page, and the first hit of
a day can be emailed (`AI_CAP_ALERT_EMAIL`). Any user can also **bring their own key** to bill their
own account and lift the limit; Settings walks through getting one and checks it.

## Getting started (local)

```bash
cd apps/web
npm install
cp .env.example .env.local     # fill in Supabase URL + anon key and at least one AI provider key
# Set up the database schema; see supabase/README.md for the migration workflow
npm run dev                    # http://localhost:3000
```

(Or from the repo root: `npm --prefix apps/web run dev`.) See
[`apps/web/.env.example`](apps/web/.env.example) for all config (required vs
optional) and [`supabase/README.md`](supabase/README.md) for the schema + RLS
model. For the phones, see [`apps/ios/README.md`](apps/ios/README.md) and
[`apps/android/README.md`](apps/android/README.md).

## Deploy (Firebase App Hosting + Supabase)

MyTailLog runs as a Next.js server on **Firebase App Hosting** (Cloud Run, builds
on every GitHub push, global CDN) over a **Supabase** project, with blobs on
**Google Cloud Storage**. Config is in
[`apps/web/apphosting.yaml`](apps/web/apphosting.yaml); the App Hosting backend's
**root directory is `apps/web`** (it's a monorepo).

**Prerequisites:** a Firebase project on the **Blaze** plan (App Hosting requires
it; metered but ~$0 at personal scale — set a budget alert) and the Firebase CLI.
What the environment needs outside the code (IAM roles, scheduler jobs, app-link
files, migrations, the new-design switch, push) is in
[`docs/deploy-prerequisites.md`](docs/deploy-prerequisites.md).

**1. Secrets** (Cloud Secret Manager, referenced by name in `apphosting.yaml`):
```bash
firebase apphosting:secrets:set NEXT_PUBLIC_SUPABASE_URL
firebase apphosting:secrets:set NEXT_PUBLIC_SUPABASE_ANON_KEY
firebase apphosting:secrets:set ANTHROPIC_API_KEY
firebase apphosting:secrets:set OPENAI_API_KEY
firebase apphosting:secrets:set ENCRYPTION_KEY        # AES key for at-rest secret encryption; `openssl rand -base64 32`
firebase apphosting:secrets:set SUPABASE_SECRET_KEY   # Supabase → API Keys → "Create secret key" (also writes the ai_usage ledger)
# For the daily reminder/sync cron (optional but recommended):
firebase apphosting:secrets:set RESEND_API_KEY        # for reminder email
firebase apphosting:secrets:set CRON_SECRET           # random string; gates the cron endpoint
```

**ADS-B passive hours run outside the app.** OpenSky blackholes Google Cloud
egress — from Cloud Run the TCP handshake to their host never completes, while a
GitHub-hosted runner reaches it in under a second — so the sweep lives in
[`.github/workflows/adsb-sweep.yml`](./.github/workflows/adsb-sweep.yml) and the
credentials are **repository** secrets, not App Hosting ones. The runner never
touches the database: it asks `/api/cron/adsb` what to query and posts the
results back. Set these under *Settings → Secrets and variables → Actions*:

| Secret | Where it comes from |
| --- | --- |
| `OPENSKY_CLIENT_ID` | opensky-network.org → Account → API client |
| `OPENSKY_CLIENT_SECRET` | OAuth2 client credentials (anonymous access was removed in 2026) |
| `CRON_SECRET` | the same value you set for App Hosting above |

Self-hosting somewhere that *can* reach OpenSky? Run `node scripts/adsb-sweep.mjs`
from any scheduler with those three in the environment plus `MYTAILLOG_URL`.

Non-secret config in [`apphosting.yaml`](apps/web/apphosting.yaml): `NEXT_PUBLIC_SITE_URL`
(pins the public origin), Anthropic's `EXTRACTION_MODEL` / `TEXT_MODEL`, OpenAI's
`OPENAI_HANDWRITING_MODEL` / `OPENAI_OCR_MODEL` / `OPENAI_TEXT_MODEL`, and the AI cost caps
(`AI_SHARED_USER_DAILY_CALLS`, `AI_OWN_USER_DAILY_CALLS`, `AI_SHARED_DAILY_USD`, and the optional
`AI_LAUNCH_DAILY_USD` / `AI_LAUNCH_UNTIL` launch ceiling).
**`ENCRYPTION_KEY` must match between prod and any local `.env.local` that shares
the same database** — a value encrypted under one key can't be decrypted under
another.

**2. Backend** — Firebase console → **App Hosting → Get started** → connect the
GitHub repo + `main` branch, and set the **Root directory** to **`apps/web`**.
Every push to `main` builds and rolls out. (`apphosting.yaml` sets scale-to-zero,
`maxInstances: 2`, 1 vCPU / 1 GiB.)

**2b. Blob storage (GCS)** — create a bucket in the same project/region and grant
the App Hosting runtime service account object access (no key file — it uses
Application Default Credentials):
```bash
gcloud storage buckets create gs://<bucket> --location=<region> --uniform-bucket-level-access
gcloud storage buckets add-iam-policy-binding gs://<bucket> \
  --member="serviceAccount:<app-hosting-runtime-SA>" --role="roles/storage.objectAdmin"
```
Set `GCS_BUCKET` + `STORAGE_BACKEND: gcs` in `apphosting.yaml` (both non-secret).
Verify from the deployed app as an admin: `GET /api/admin/storage-check` → `ok:true`.
To migrate existing objects off Supabase Storage, run
`node apps/web/scripts/migrate-storage-to-gcs.mjs` (walks the DB; idempotent).

**3. Supabase auth URLs** (fixes magic links landing on `localhost`):
Supabase → **Authentication → URL Configuration** → **Site URL**
`https://mytaillog.com`, **Redirect URLs** `https://mytaillog.com/auth/callback`.
Configure custom SMTP (e.g. Resend) to lift the built-in email rate limit.

**4. Custom domain** — App Hosting → **Add custom domain** → add the DNS records;
Google provisions a managed TLS cert.

**5. Migrations** — commit each new SQL file in `supabase/migrations/`, then
apply it through Supabase MCP to test and then production, **one file at a time**,
verifying each project before the next file and before deploying application
code. Note the two distinct `0060` files. See
[`supabase/README.md`](supabase/README.md) for the release workflow. Enum-adding
migrations (e.g. `0004`/`0017`) must be applied before deploying code that uses
the new value.

**6. Scheduled jobs** — create the **Cloud Scheduler** jobs for `/api/cron/daily`,
`/api/cron/backup` and `/api/cron/reader` (every minute; pages aren't read without
it), each a `POST` with header `Authorization: Bearer <CRON_SECRET>`. Settings in
[`docs/deploy-prerequisites.md`](docs/deploy-prerequisites.md#cloud-scheduler-jobs).

**7. The new design** — `UI_V2_DEFAULT` in `apphosting.yaml` decides what owners who
haven't chosen see. Production has it `"off"` (the current design, with **Try the
new design** to opt in); remove it to make the new design the default.

### Cost & known ceilings
- **App Hosting / Cloud Run:** scale-to-zero → ~$0 idle; Cloud Run free tier
  covers personal traffic. Blaze has no hard cap — set a budget alert.
- **Request timeout:** Cloud Run default 300s covers extraction and full-history
  scans (`maxDuration` in the routes is a Vercel-only hint, ignored here).
- **Supabase free:** 1 GB storage (scans), 500 MB DB, pauses after 7 days idle,
  no automatic backups (use the in-app `.zip` export, or Supabase Pro).

The app also deploys to **Vercel** (Hobby caps functions at 60s and is
non-commercial); Cloud Run avoids both.

## Data isolation & privacy

Every record belongs to the users who own or are shared on its aircraft, enforced
by Postgres row-level security — not just app code. Aircraft records (tail
numbers, serials, owner names, home base) are treated as **sensitive personal
data**. Sharing is by email with viewer/contributor roles. Per-user secrets
(MyFlightBook OAuth client secret + tokens, and a user's own Anthropic key) are
**encrypted at rest** (AES-256-GCM) and only ever decrypted server-side — never
sent to the browser. Responses carry defense-in-depth security headers (CSP,
frame/HSTS/nosniff), and redirect origins are pinned to a configured value rather
than a request header. The elevated (RLS-bypassing) code paths — the daily cron
and the `ai_usage` ledger write — use a Supabase secret API key: the cron is
scoped to its endpoint behind a shared-secret gate, and the ledger write exists
so the shared-key cost guard can't be forged by a client.

Found a security problem? Please report it privately — see
[`SECURITY.md`](SECURITY.md). Don't open a public issue.

## Explicitly out of scope

eSignatures (keeps us in "index of the physical record" territory, avoiding
AC 120-78A), parts procurement/inventory, work orders, flight scheduling, and MRO
multi-fleet management.

## Changelog

Notable changes are in [`CHANGELOG.md`](./CHANGELOG.md); the OAuth API design of
record is [`docs/oauth-api-plan.md`](./docs/oauth-api-plan.md) and the MyFlightBook
integration guide is [`docs/mfb-integration.md`](./docs/mfb-integration.md).

## License

[MIT](./LICENSE)
