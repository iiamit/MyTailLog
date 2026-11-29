// ===========================================================================
// Re-encode stored logbook page scans (SEC-04). Phones upload pages straight to
// storage through signed URLs, so scans stored before the magic-byte gate were
// never checked on the server. This walks every page (and its thumbnail),
// re-encodes each scan the image guard accepts as a plain JPEG, and lists every
// scan it refuses for a person to look at. It never deletes anything. Scans it
// already wrote are skipped, so running it again rewrites nothing.
//
//   npx tsx --conditions=react-server scripts/reencode-page-images.ts         # dry run: report only
//   npx tsx --conditions=react-server scripts/reencode-page-images.ts --apply \
//     --project <supabase-host> --backup-dir <local dir>     # rewrite, after saving each original locally
//
// (react-server, because lib/storage is marked server-only.)
//
// Env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY and the storage backend's
// own settings (STORAGE_BACKEND, GCS_BUCKET…), exactly as the server uses them.
// --project must repeat the Supabase host, so a shell pointed at the wrong
// project refuses to write. Inbox pages (<aircraft>/inbox/…) are skipped: they
// are immutable and their sha256 is recorded on the inbox item.
//
// Owner-run only. Do not point it at production without a reviewed dry run.
// ===========================================================================

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createServiceClient } from "../src/lib/supabase/service";
import { getBlob, putBlob } from "../src/lib/storage";
import { configureImageWorker } from "../src/lib/images/guard";
import { backupTarget, planReencode, skipReencodePath } from "../src/lib/images/reencode";

const PAGE_SIZE = 500;

function fail(message: string): never {
  console.error(`reencode-page-images: ${message}`);
  process.exit(1);
}

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

type Row = { path: string; aircraft: string; page: string; outcome: string; detail?: string; before?: string; after?: string };

async function main() {
  const apply = process.argv.includes("--apply");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) fail("NEXT_PUBLIC_SUPABASE_URL is not set.");
  const host = new URL(url).host;
  const backupDir = arg("--backup-dir");
  if (apply) {
    if (arg("--project") !== host) fail(`--apply needs --project ${host} to confirm the target.`);
    if (!backupDir) fail("--apply needs --backup-dir, where each original is saved before it is rewritten.");
  }
  configureImageWorker();
  const svc = createServiceClient();
  const report: Row[] = [];
  let after: string | null = null;

  for (;;) {
    let query = svc.from("page").select("id, aircraft_id, storage_path, thumbnail_path").order("id").limit(PAGE_SIZE);
    if (after) query = query.gt("id", after);
    const { data, error } = await query;
    if (error) fail(error.message);
    if (!data?.length) break;
    for (const page of data) {
      for (const path of [page.storage_path, page.thumbnail_path]) {
        if (!path) continue;
        const row: Row = { path, aircraft: page.aircraft_id, page: page.id, outcome: "" };
        report.push(row);
        if (skipReencodePath(path)) { row.outcome = "skipped_inbox"; continue; }
        const blob = await getBlob(path, page.aircraft_id);
        if (!blob) { row.outcome = "missing"; continue; }
        const plan = await planReencode(blob.data);
        row.before = plan.before;
        if (plan.action === "refuse") { row.outcome = "refused"; row.detail = plan.reason; continue; }
        if (plan.action === "skip") { row.outcome = "already_reencoded"; continue; }
        row.after = plan.after;
        row.detail = `from ${plan.from}`;
        if (!apply) { row.outcome = "would_reencode"; continue; }
        // storage_path comes from the database: never let it write outside --backup-dir.
        const saved = backupTarget(backupDir!, path);
        if (!saved) { row.outcome = "unsafe_path"; row.detail = "storage path escapes --backup-dir; not rewritten"; continue; }
        mkdirSync(dirname(saved), { recursive: true });
        writeFileSync(saved, blob.data);
        const { error: putError } = await putBlob(path, plan.bytes, { contentType: "image/jpeg", upsert: true });
        row.outcome = putError ? "write_failed" : "reencoded";
        if (putError) row.detail = putError;
      }
    }
    after = data[data.length - 1].id;
    if (data.length < PAGE_SIZE) break;
  }

  const tally = report.reduce<Record<string, number>>((t, r) => ({ ...t, [r.outcome]: (t[r.outcome] ?? 0) + 1 }), {});
  const out = `reencode-report-${host}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(out, JSON.stringify({ host, apply, tally, rows: report }, null, 2));
  console.log(`${apply ? "Applied" : "Dry run"} on ${host}: ${JSON.stringify(tally)}\nReport: ${out}`);
  if (report.some((r) => r.outcome === "write_failed")) process.exit(2);
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
