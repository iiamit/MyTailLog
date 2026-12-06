import { test, expect } from "./fixtures";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { unzipSync, strFromU8 } from "fflate";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { chooseDesign } from "./design";

// Exercise the supported design explicitly, independent of the server default.
test.beforeEach(async ({ page }) => {
  await chooseDesign(page, "v2", "/hangar");
});

// Backup export → re-import round trip. This is the executable guard for the
// bug that shipped in #98: `exportBackup` destructured its parallel queries in
// the wrong order, so log entries were written into the archive's `pages` and
// vice-versa. That swap TYPECHECKS CLEANLY (both are row arrays), so only a
// value-level assertion catches a re-swap — hence the column-shape checks below
// and the actual import, which is what really broke for users (a restore died
// with "Could not find the 'ad_refs' column of 'page'").
//
// Both halves run entirely in the browser (the .zip is built client-side and
// downloaded via an object URL; import inserts through the browser Supabase
// client), so this drives the real code paths users hit.
const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};

// Deliberately ASYMMETRIC counts: with 1 page and 3 entries a swap can't hide
// behind matching array lengths.
const PAGE_COUNT = 1;
const ENTRY_COUNT = 3;

test("backup: export archive keeps pages and entries distinct, and re-imports cleanly", async ({
  page,
  scratch,
}) => {
  const admin: SupabaseClient = createClient(env("TEST_SUPABASE_URL"), env("TEST_SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false },
  });

  // --- Seed: one page + three entries on the scratch aircraft ---------------
  const { data: logbooks } = await admin
    .from("logbook")
    .select("id, type")
    .eq("aircraft_id", scratch.id);
  const airframe = logbooks!.find((l) => l.type === "airframe")!.id;

  const pageId = randomUUID();
  const storagePath = `${scratch.id}/e2e-backup-${pageId}.png`;
  const { error: uploadError } = await admin.storage.from("logbook-pages").upload(
    storagePath, fs.readFileSync("public/favicon.png"), { contentType: "image/png" },
  );
  expect(uploadError, `seed scan: ${uploadError?.message}`).toBeFalsy();
  const { error: pErr } = await admin.from("page").insert({
    id: pageId,
    aircraft_id: scratch.id,
    logbook_id: airframe,
    storage_path: storagePath,
    page_sequence: 1,
    review_status: "unreviewed",
    extraction_status: "pending",
  });
  expect(pErr, `seed page: ${pErr?.message}`).toBeFalsy();

  const { data: seededEntries, error: eErr } = await admin
    .from("log_entry")
    .insert(
      Array.from({ length: ENTRY_COUNT }, (_, i) => ({
        aircraft_id: scratch.id,
        logbook_id: airframe,
        page_id: pageId,
        entry_date: `2026-0${i + 1}-15`,
        description: `E2E entry ${i + 1}`,
        ad_refs: [`AD-E2E-${i + 1}`],
      })),
    )
    .select("id, description");
  expect(eErr, `seed entries: ${eErr?.message}`).toBeFalsy();

  // A Vault document ATTACHED to one of those entries (0041 log_entry_id). The
  // ids are regenerated on import, so this fails hard unless importBackup remaps
  // the FK — without the remap the insert hits a foreign-key violation and the
  // whole restore dies. Also proves the attachment isn't silently dropped.
  const attachedTo = seededEntries!.find((e) => e.description === "E2E entry 2")!.id;
  const { error: dErr } = await admin.from("document").insert({
    aircraft_id: scratch.id,
    type: "form_8130_3",
    title: "E2E attached tag",
    log_entry_id: attachedTo,
  });
  expect(dErr, `seed document: ${dErr?.message}`).toBeFalsy();

  // --- Export: click the real button, capture the real download -------------
  await page.goto(`/account/data?aircraft=${scratch.id}`);
  const downloadPromise = page.waitForEvent("download", { timeout: 30_000 });
  await page.getByRole("button", { name: "Download backup", exact: true }).click();
  const download = await downloadPromise;

  expect(download.suggestedFilename()).toContain(scratch.tail);
  expect(download.suggestedFilename()).toMatch(/\.zip$/);

  const zipPath = await download.path();
  const entries = unzipSync(new Uint8Array(fs.readFileSync(zipPath!)));

  // --- Assert the archive's records didn't get crossed ----------------------
  const manifest = JSON.parse(strFromU8(entries["manifest.json"]));
  expect(manifest.format).toBe("mytaillog-backup");
  expect(manifest.tail_number).toBe(scratch.tail);
  expect(manifest.counts.pages, "manifest page count").toBe(PAGE_COUNT);
  expect(manifest.counts.log_entries, "manifest entry count").toBe(ENTRY_COUNT);

  const data = JSON.parse(strFromU8(entries["data.json"]));
  expect(data.pages).toHaveLength(PAGE_COUNT);
  expect(data.log_entries).toHaveLength(ENTRY_COUNT);

  // The actual swap guard: each array must carry ITS OWN table's columns.
  // `storage_path` exists only on page; `ad_refs`/`entry_date` only on log_entry.
  expect(data.pages[0], "pages[] must hold page rows, not entries").toHaveProperty("storage_path");
  expect(data.pages[0]).not.toHaveProperty("ad_refs");
  expect(data.log_entries[0], "log_entries[] must hold entry rows, not pages").toHaveProperty("ad_refs");
  expect(data.log_entries[0]).toHaveProperty("entry_date");
  expect(data.log_entries[0]).not.toHaveProperty("storage_path");

  // --- Re-import: the archive must actually restore -------------------------
  let importedId: string | null = null;
  try {
    await page.goto("/hangar#import");
    const importButton = page.getByRole("button", { name: "Import a backup", exact: true });
    // #import focuses this button after hydration, before its file handler can receive a selection.
    await expect(importButton).toBeFocused();
    const chooseArchive = page.waitForEvent("filechooser");
    await importButton.click();
    await (await chooseArchive).setFiles(zipPath!);

    // Success = redirected to the NEW aircraft. A swapped export dies here with
    // a PostgREST column error surfaced in the import card.
    await page.waitForURL(/\/aircraft\/[0-9a-f-]{36}\/status$/, { timeout: 60_000 });
    importedId = new URL(page.url()).pathname.split("/")[2];

    expect(importedId, "import should land on a new aircraft").not.toBe(scratch.id);
    await expect(page.getByText(/ad_refs|Import failed|isn't a MyTailLog backup/i)).toHaveCount(0);

    // The restored copy carries the same record counts, still un-crossed.
    const [restoredPages, restoredEntries] = await Promise.all([
      admin.from("page").select("id").eq("aircraft_id", importedId),
      admin.from("log_entry").select("id, ad_refs").eq("aircraft_id", importedId),
    ]);
    expect(restoredPages.data).toHaveLength(PAGE_COUNT);
    expect(restoredEntries.data).toHaveLength(ENTRY_COUNT);
    expect(restoredEntries.data![0].ad_refs, "entry payload survived the round trip").toBeTruthy();

    // The attachment points at the RESTORED entry, not the source one.
    const { data: restoredDocs } = await admin
      .from("document")
      .select("title, log_entry_id")
      .eq("aircraft_id", importedId);
    expect(restoredDocs, "the attached document restored").toHaveLength(1);
    const newEntryIds = new Set(restoredEntries.data!.map((e) => e.id));
    expect(restoredDocs![0].log_entry_id, "attachment must survive the round trip").toBeTruthy();
    expect(
      newEntryIds.has(restoredDocs![0].log_entry_id!),
      "the attachment must be remapped to the restored entry, not the source's id",
    ).toBe(true);
  } finally {
    // The imported aircraft gets a fresh id, so the scratch fixture's teardown
    // doesn't cover it.
    if (importedId) await admin.from("aircraft").delete().eq("id", importedId);
    await admin.storage.from("logbook-pages").remove([storagePath]);
  }
});
