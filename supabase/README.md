# Database — schema & migrations

Schema versioning is on from day one, because bad schema decisions are expensive
to migrate once real 50-year logbook data is in it. Migrations are plain SQL in
`migrations/`, applied in filename order.

## Migrations

| File | What it adds |
|------|--------------|
| `0001_schema_v1.sql` | Core entities + RLS: `profile`, `aircraft`, `logbook`, `page`, `log_entry`, `document`, `component`. |
| `0002_storage.sql` | Private `logbook-pages` storage bucket + object-level RLS. |

## Entity map (schema v1)

```
auth.users ──1:1── profile
     │
     └─owns─► aircraft ──1:N─► logbook ──1:N─► page ──1:N─► log_entry
                 │                                              ▲
                 ├──1:N─► document                              │ install/removal
                 └──1:N─► component ────────────────────────────┘
```

- **aircraft** — top-level owned entity. `engine_serials` / `prop_serials` are
  arrays to cover single- and multi-engine without a separate table yet.
- **logbook** — `{airframe, engine, prop}`; `component_ref` splits multiple
  engine/prop books on twins.
- **page** — one scanned image (in storage) + its OCR text, confidence, and
  review status (`unreviewed` / `confirmed` / `disputed`).
- **log_entry** — structured extraction from a page. `field_confidence` (jsonb)
  carries per-field scores so the review UI flags exactly which fields are low.
  `owner_confirmed` gates whether an entry may drive a reminder (Phase 2).
- **document** — 337 / 8130-3 / STC / ICA / W&B — first-class, *not* log entries.
- **component** — part lifecycle (PN/SN, install/removal entry links, life
  limit), distinct from the free-text `log_entry.parts`.

Later migrations add more aircraft-scoped tables on the same RLS pattern —
`ad_compliance`/`ad_reference`, `maintenance_item`, `weight_balance`,
`scanned_document`, `equipment_proposal`, `oil_analysis_sample`, `aircraft_share`,
`mfb_connection`/`hours_reading` — plus user-scoped `ai_usage` (AI cost ledger,
service-role-written per `0032`) and `user_ai_key` (encrypted BYO Anthropic key).
Third-party secrets and BYO keys are AES-256-GCM encrypted at rest (`ENCRYPTION_KEY`).

The **OAuth provider** (`0033`/`0034`) adds `oidc_payloads` (Panva `oidc-provider`
storage — server-only, RLS-denied to clients), `oauth_client` (self-serve apps,
owner-scoped; confidential secrets encrypted in `client_secret_cipher`),
`oauth_aircraft_grant` (per-aircraft consent — the Resource Server's authz
boundary), and `oauth_access_log` (audit).

## Data isolation (RLS)

Single-owner from day one, enforced in Postgres — not just app code:

- `aircraft` policies scope to `owner_id = auth.uid()`.
- Every child table authorizes through **`has_aircraft_access(aircraft_id)`**.
  That function is the *only* place ownership is decided, so the future
  `aircraft_share` model (read/contribute grants) and ownership transfer plug in
  by editing one function — no policy rewrite.
- Storage objects are keyed `<aircraft_id>/...` and authorized the same way.
- **Exception — the OAuth Resource Server does NOT rely on RLS.** An OAuth access
  token is not a Supabase JWT, so `/api/v1` authorizes explicitly in app code
  (token → scope → aircraft ∈ `oauth_aircraft_grant`) and reads via the service
  client filtered to that aircraft. `oidc_payloads` is server-only; `oauth_client`
  / `oauth_aircraft_grant` / `oauth_access_log` keep owner-scoped RLS for the
  in-app portal + Connected-apps views.

## Applying migrations

As of 2026-10-13, test and production both have every migration through `0062`,
including both distinct `0060` files. Treat those files as the verified baseline;
do not replay them. Earlier changes were applied outside Supabase's migration
history, so its historical migration list does not represent this baseline.

For each new change, add a uniquely named, sequential SQL file here and commit
it with the application change. During the release, apply that file through the
project-scoped Supabase MCP `apply_migration` tool to **test**, verify the schema
and behavior, then apply the same SQL to **production** and verify it there.
Record which file was applied to each project in the release notes. Do not use
`supabase db push` against these projects unless their migration histories have
first been reconciled with the repository.

Before applying, replay every migration on a throwaway local Postgres:
`supabase/tests/run-migrations.sh` (Postgres 15+ binaries, e.g.
`brew install postgresql@17`). It stubs the Supabase objects
(`tests/bootstrap.sql`), seeds rows before 0069, and runs `tests/checks.sql`.

### Numbering gaps and odd names

The numbers `0087`–`0089` and `0092`–`0105` were never used: no file with those
numbers exists in any branch's history, so there is nothing to apply or look
for. `0060` is used twice (both files are applied, see above), and
`0075a`/`0075b` and `0077a`/`0077b` carry a letter because an enum value must be
committed in its own file before the next file uses it. New files take the next free number.

### Schema snapshot (`schema.sql`)

`supabase/schema.sql` is `pg_dump --schema-only` of the schema every migration
builds, replayed in a disposable Postgres by `scripts/schema-dump.py`. It is the
place to read a function's current body, a table's policies and grants, or its
indexes, without reconstructing them from the files that redefined them. The CI
`database-transactions` job runs `python scripts/schema-dump.py --check` and
fails when the committed file is stale; regenerate it with
`python scripts/schema-dump.py` (same pinned `pgserver`/`psycopg` as CI) and
commit it with the migration. It covers the application schemas only; the
Supabase stand-ins in `tests/bootstrap.sql` (`auth`, `storage`, `extensions`)
are left out.

### Release checklist: migration drift

Before and after applying migrations to a project, compare what it has recorded
with the repository:

```sh
SUPABASE_ACCESS_TOKEN=... python scripts/migration-drift.py --project-ref <ref> [--through NNNN]
```

or run `select version, name from supabase_migrations.schema_migrations order by version`
in the project's SQL editor, save the result as JSON, and pass `--applied file.json`.
It lists repository files after the `0062` baseline with no record in the project,
and recorded names the repository doesn't have, and exits 1 on either. Use
`--through` with the last file you meant to apply. It only reads; it never runs
in CI and never connects to a project on its own.

### Notes for 0128–0134

For an existing deployment, prepare the replacement RPCs with **0132a**, deploy the new web callers, and only then apply **0133 and 0134**. Keep the other additive migrations ahead of the web build. See the [staged rollout instructions](../docs/deploy-prerequisites.md#migrations-0133-and-0134-deploy-the-rpc-callers-before-closing-direct-writes). Fresh databases still replay all files in filename order.

- **0130 and 0131 indexes: pre-build required.** Migrations run inside a
  transaction, where `CREATE INDEX CONCURRENTLY` can't. A plain build holds a
  SHARE lock until the file commits, and every synced write inserts into
  `change_log`, so on a project with real data the five `change_log`, `page`
  and `log_entry` indexes must be built `CONCURRENTLY` first and checked valid
  (`pg_index.indisvalid`). The statements, the check and the rebuild for an
  invalid index are in
  [`docs/deploy-prerequisites.md`](../docs/deploy-prerequisites.md#migrations-0130-and-0131-pre-build-the-big-indexes).
  The migrations then find them and only build the small tables' indexes.
- **Lock timeout.** 0128 to 0134 run `set local lock_timeout = '5s'`, so a file
  that queues behind a long transaction fails fast instead of holding up writes
  while it waits. Nothing is applied when that happens; run the file again.
- **0131 retention flags.** `prune_retention()` runs from the daily job. It
  always trims view logs older than two years; the change_log prune and the
  90-day receipt expiry stay off until
  `update sync_retention set change_log_prune_enabled = true, receipt_expiry_enabled = true;`
  is run on that project. Apply 0131 before the web build that calls it; until
  then the daily job falls back to the two-year view trim.
- **0132 storage scope.** It validates each of 0106's `NOT VALID` storage-path
  checks that no existing row violates, and leaves the others `NOT VALID` with a
  `WARNING` naming the constraint and the row count. Find those rows with, for
  example,
  `select id, aircraft_id, storage_path from page where storage_path is not null and not aircraft_storage_path(storage_path, aircraft_id);`
  (likewise `page.thumbnail_path`, `document.storage_path`,
  `squawk_photo.storage_path` and `thumbnail_path`, `hours_reading.photo_path`),
  fix or remove them, then run 0132's block again.
