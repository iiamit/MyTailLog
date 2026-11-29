import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { csv, dueCsvRows, entriesCsvRows, type EntryCsvRow } from "../src/lib/exportCsv";
import { buildSummary, summaryText, type ShareExtras, type ShareInput } from "../src/lib/share/model";
import { restorableEntry } from "../src/lib/backup/import";
import { buildReadme } from "../src/lib/backup/readme";
import type { BackupData, BackupManifest } from "../src/lib/backup/format";
import type { MapInput } from "../src/lib/mapModel";

// TST-08 / 00 §3.2 / 13 §7.2: an entry read by AI and not yet confirmed moves nothing, and no export says
// otherwise. The CSV export (entries and due list), the summary copied as text and the backup archive each
// keep the gate; taking it out of any of them fails here.
const fx = JSON.parse(readFileSync(new URL("../../../packages/shared/fixtures/map-model.json", import.meta.url), "utf8"));
const base = fx.cases.find((c: { name: string }) => c.name === "N734DM");
const withAi = fx.cases.find((c: { name: string }) => c.name.startsWith("unconfirmed:"));
const extras: ShareExtras = {
  aircraft: { tail_number: "N734DM", make: "Cessna", model: "172N", year: 1978, serial_number: "17269841", engine_serials: [], prop_serials: [] },
  ownerName: null, ads: [], squawks: [], components: [], wb: null,
};
const share = (c: { input: MapInput; today: string }): ShareInput => ({ input: c.input, today: c.today, extras });

const entry = (over: Partial<EntryCsvRow>): EntryCsvRow => ({
  entry_date: "2026-11-01", logbook_id: "lb-eng", hobbs: null, tach: 4240, description: "Engine overhaul", work_performed: null,
  parts: null, signature_name: null, mechanic_cert_number: null, ad_refs: null, sb_refs: null, trust: "confirmed", ...over,
});

test("entries CSV: an AI-read entry is never marked confirmed; a replaced owner note no longer counts", () => {
  const rows = entriesCsvRows(
    [
      entry({ trust: "ai_read", description: "AI read" }),
      entry({ trust: "confirmed", description: "Confirmed" }),
      entry({ trust: "signed", description: "Signed" }),
      entry({ trust: "confirmed", description: "Replaced note", replaced_by_entry_id: "e-scan" }),
    ],
    () => "Engine",
  );
  const confirmed = rows[0].indexOf("Confirmed");
  assert.ok(confirmed > 0, "the CSV has a Confirmed column");
  assert.deepEqual(rows.slice(1).map((r) => [r[4], r[confirmed]]), [
    ["AI read", "no"], ["Confirmed", "yes"], ["Signed", "yes"], ["Replaced note", "no"],
  ]);
});

test("due-list CSV: AI-read entries change no row", () => {
  assert.ok(withAi.input.log_entry.length > base.input.log_entry.length, "the fixture adds AI-read entries");
  assert.ok(withAi.input.item_completion.length > base.input.item_completion.length, "and completions pointing at them");
  const gated = csv(dueCsvRows(buildSummary(share(withAi))));
  assert.equal(gated, csv(dueCsvRows(buildSummary(share(base)))));
  // The AI-read transponder test (2026-11-02) must not make the transponder current.
  assert.match(gated, /Transponder[^\r\n]*,Due soon,/);
});

test("summary copied as text: AI-read entries change no line", () => {
  assert.equal(summaryText(buildSummary(share(withAi))), summaryText(buildSummary(share(base))));
  assert.doesNotMatch(summaryText(buildSummary(share(withAi))), /Nov 2, 2026/, "the AI-read transponder date is not a last-done date");
});

test("backup restore: an unconfirmed entry comes back unconfirmed and an e-signature does not come back", () => {
  const unconfirmed = restorableEntry({ id: "e1", trust: "ai_read", owner_confirmed: false, description: "Read by AI" });
  assert.equal(unconfirmed.owner_confirmed, false);
  assert.equal("trust" in unconfirmed, false, "trust is regenerated from owner_confirmed, never copied");
  const inAppSigned = restorableEntry({ id: "e2", trust: "signed", owner_confirmed: false, authored_signed_at: "2026-11-01T00:00:00Z", description: "Signed in app" });
  assert.equal(inAppSigned.owner_confirmed, false);
  assert.equal("authored_signed_at" in inAppSigned, false, "a restored zip cannot prove the signature, so the entry is not signed");
});

test("backup README tells a reader which entries are unconfirmed", () => {
  const data = {
    aircraft: { id: "ac", tail_number: "N734DM" },
    logbooks: [], pages: [], components: [], ad_compliance: [], maintenance_items: [], documents: [],
    log_entries: [{ id: "e1", trust: "ai_read", owner_confirmed: false }],
  } as unknown as BackupData;
  const manifest = { tail_number: "N734DM", exported_at: "2026-11-28T00:00:00Z", counts: { log_entries: 1 }, app: "MyTailLog" } as unknown as BackupManifest;
  const readme = buildReadme(data, manifest);
  assert.match(readme, /ai_read/);
  assert.match(readme, /not yet confirmed/);
  assert.match(readme, /moves? no due date/);
});
