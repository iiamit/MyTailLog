import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { computeStatus, type DueItem } from "../src/lib/due/engine";
import { buildDossier, buildSummary, pageCode, summaryText, PAGE_KEY, type ShareExtras, type ShareInput, type SummaryRow } from "../src/lib/share/model";
import { dueCsvRows } from "../src/lib/exportCsv";
import { noPageReason, splitPageLabel } from "../src/lib/v2/status";
import type { MapInput } from "../src/lib/mapModel";

// TST-08 / 00 §4: every derived due value can be traced to its page. Status (PageCite or the "your note"
// reason), the summary (screen, record room, PDF), the dossier's due table, the summary copied as text and
// the due-list CSV all cite the same page for the same item, or say why there is none.
const fx = JSON.parse(readFileSync(new URL("../../../packages/shared/fixtures/map-model.json", import.meta.url), "utf8"));
const base = fx.cases.find((c: { name: string }) => c.name === "N734DM");
const { _options: _ignored, ...baseInput } = base.input;
void _ignored;
// The fixture's engine overhaul entry points at a page the fixture leaves out; give it one, and add a tracked document.
const input = {
  ...baseInput,
  page: [...baseInput.page, { id: "p-lb-eng-2005-09-14", logbook_id: "lb-eng", page_sequence: 12, extraction_status: "extracted" }],
  document: [{ id: "doc-reg", type: "registration", title: "Registration", track_expiry: true, expires_on: "2027-06-30", renews_every_months: null, remind_lead_days: null }],
} as unknown as MapInput;
const extras: ShareExtras = {
  aircraft: { tail_number: "N734DM", make: "Cessna", model: "172N", year: 1978, serial_number: null, engine_serials: [], prop_serials: [] },
  ownerName: null, ads: [], squawks: [], components: [], wb: null,
};
const share: ShareInput = { input, today: base.today, extras };
const status = computeStatus(input, base.today);
const byKey = new Map(status.items.map((i) => [i.key, i]));

/** What every surface must show for an item: its page code, "Docs", "Note" for the owner's note, or nothing when there is no record. */
function expectedCite(i: DueItem): string | null {
  const code = pageCode(i.lastDone?.pageLabel ?? null);
  if (code) return code;
  if (i.source === "document") return "Docs";
  if (i.lastDone?.date && !i.lastDone.entryId) return "Note";
  return null;
}

test("the fixture exercises a logbook page, an owner note, a document and no record", () => {
  const kinds = status.items.map(expectedCite);
  assert.ok(kinds.includes("EN 12"), "a row backed by a logbook page");
  assert.ok(kinds.includes("Note"), "a row backed by the owner's note");
  assert.ok(kinds.includes("Docs"), "a row backed by a document");
  assert.ok(status.items.some((i) => !i.lastDone?.date && i.source !== "document"), "a row with no record");
});

test("Status: every row with a last-done value has a PageCite or says why not", () => {
  for (const i of status.items) {
    if (!i.lastDone?.date && i.lastDone?.hours == null) continue;
    if (i.lastDone.pageId && splitPageLabel(i.lastDone.pageLabel)) continue;
    const reason = noPageReason(i).text;
    assert.ok(/your note|in Documents/.test(reason), `${i.label}: no page and no reason (${reason})`);
  }
});

test("summary, dossier, text copy and due-list CSV cite the same page for every row", () => {
  const summary = buildSummary(share);
  const dossier = buildDossier(share);
  const text = summaryText(summary);
  const csvRows = dueCsvRows(summary);
  const pageCol = csvRows[0].indexOf("Page");
  assert.equal(summary.items.length, status.items.length);
  summary.items.forEach((row: SummaryRow, n) => {
    const item = byKey.get(row.key)!;
    const want = expectedCite(item);
    assert.equal(row.page, want, `summary ${row.label}`);
    assert.equal(dossier.due[n].page, want, `dossier ${row.label}`);
    assert.equal(csvRows[n + 1][pageCol], want, `CSV ${row.label}`);
    if (want) assert.ok(text.includes(`- ${row.label}: ${row.status}.`) && text.split("\n").some((l) => l.startsWith(`- ${row.label}:`) && l.endsWith(`[${want}]`)), `text ${row.label}`);
    if (item.lastDone?.date) assert.ok(want, `${row.label} has a last-done date but no page, document or note`);
  });
  for (const code of ["AF", "EN", "Docs", "Note"]) assert.ok(PAGE_KEY.includes(code), `the page key explains ${code}`);
  assert.ok(text.includes(PAGE_KEY));
});

test("type level: a due value cannot drop its page fields", () => {
  const ok: NonNullable<DueItem["lastDone"]> = { date: "2026-01-01", hours: null, entryId: null, pageId: null, pageLabel: null, trust: null, signer: null };
  // @ts-expect-error pageId and pageLabel are required (null when there is no page), so a surface cannot forget them
  const missing: NonNullable<DueItem["lastDone"]> = { date: "2026-01-01", hours: null, entryId: null, trust: null, signer: null };
  // @ts-expect-error every summary row carries a page field
  const row: SummaryRow = { key: "k", label: "l", lastDone: "", nextDue: "", left: "", status: "", statusKey: "current" };
  assert.ok(ok && missing && row);
});
