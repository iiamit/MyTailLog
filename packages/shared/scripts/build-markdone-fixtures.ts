// Mark done fixtures (fixtures/README.md): runs the TypeScript mark-done rules (apps/web/src/lib/due/markDone.ts) on
// each case and writes packages/shared/fixtures/mark-done.json. Never edit the JSON by hand.
//   cd apps/web && node --import tsx ../../packages/shared/scripts/build-markdone-fixtures.ts [--check]
// --check exits 1 when the committed file differs (apps/web/test/mark-done.test.ts does the same).
// The Kotlin core runs every case (apps/core/domain MarkDoneFixturesTest): the same refusal, the same `mx.complete`
// payload, and a preview equal to the item computeStatus shows after the server applies the change.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ALGO_VERSION, type DueInput, type MaintenanceItemRow } from "../../../apps/web/src/lib/due/engine";
import { markDoneLabel, markDonePayload, markDoneProblem, previewMarkDone, type MarkDoneRequest } from "../../../apps/web/src/lib/due/markDone";

const FIXTURES = new URL("../fixtures/", import.meta.url);
const FILE = "mark-done.json";
const TODAY = "2026-11-18";
const ID = "0b1c7e2a-5d3f-4c1e-9a8b-6f2d4e3c1a90";
/** An entry already on the aircraft, for "Link the logbook entry" (a UUID: the server checks the shape). */
const LINKED = "5e7a1c2b-3d4f-4a6b-8c9d-0e1f2a3b4c5d";

const mx = (id: string, kind: string, o: Partial<MaintenanceItemRow> = {}): MaintenanceItemRow => ({
  id, kind, label: kind, regulatory: true, interval_months: null, interval_hours: null, last_done_date: null,
  last_done_hours: null, next_due_date: null, next_due_hours: null, meter: null, line: null, provider_id: null,
  ifr_only: kind === "vor", expires_on: null, ...o,
});

/** N734DM-like: readings to Nov 10, 2026, an annual, a 100-hour, oil, VOR, transponder and an ELT battery. */
function aircraft(o: Partial<DueInput> = {}): DueInput {
  return {
    aircraft: { id: "ac-n734dm", tail_number: "N734DM", enrollment_date: null, enrollment_tach: null, enrollment_hobbs: null, enrollment_airframe: null, expected_hours_per_week: 3, situation_override: null },
    logbook: [{ id: "lb-af", type: "airframe" }, { id: "lb-en", type: "engine" }, { id: "lb-av", type: "avionics" }],
    hours_reading: [
      { id: "hr-1", reading_date: "2026-08-01", tach: 2120.0, hobbs: 2361.5, source: "manual" },
      { id: "hr-2", reading_date: "2026-09-20", tach: 2142.6, hobbs: 2386.9, source: "manual" },
      { id: "hr-3", reading_date: "2026-11-10", tach: 2165.3, hobbs: 2410.8, source: "manual" },
    ],
    maintenance_item: [
      mx("mx-annual", "annual", { label: "Annual inspection (91.409)", interval_months: 12, last_done_date: "2025-11-20", last_done_hours: 2050.0 }),
      mx("mx-100", "hundred_hour", { label: "100-hour inspection (91.409)", interval_hours: 100, last_done_date: "2026-03-02", last_done_hours: 2080.4 }),
      mx("mx-oil", "oil_change", { label: "Oil change", regulatory: false, interval_hours: 50, last_done_date: "2026-08-01", last_done_hours: 2361.5 }),
      mx("mx-vor", "vor", { label: "VOR check (91.171)", interval_months: 1, last_done_date: "2026-10-01" }),
      mx("mx-xpdr", "transponder", { label: "Transponder test (91.413)", interval_months: 24, last_done_date: "2024-12-03" }),
      mx("mx-eltb", "elt_battery", { label: "ELT battery", expires_on: "2027-03-31" }),
    ],
    ...o,
  };
}

type Case = { name: string; today?: string; input: DueInput; request: MarkDoneRequest };
const req = (o: Partial<MarkDoneRequest> & Pick<MarkDoneRequest, "itemId" | "itemLabel">): MarkDoneRequest =>
  ({ date: TODAY, hours: null, meter: "tach", vor: null, ...o });
const vor = { place: "KBED VOT", bearingError: "+2°", logbookId: "lb-av", signature: "Pat Owner", notes: null };

const cases: Case[] = [
  { name: "annual done today: calendar month rule from today", input: aircraft(),
    request: req({ itemId: "mx-annual", itemLabel: "Annual inspection (91.409)", hours: 2166.0 }) },
  { name: "annual done today without hours", input: aircraft(),
    request: req({ itemId: "mx-annual", itemLabel: "Annual inspection (91.409)" }) },
  { name: "100-hour done at the meter: hours limit resets from the entered tach", input: aircraft(),
    request: req({ itemId: "mx-100", itemLabel: "100-hour inspection (91.409)", hours: 2165.3, date: "2026-11-12" }) },
  { name: "oil change on hobbs: the item's meter is the one entered", input: aircraft(),
    request: req({ itemId: "mx-oil", itemLabel: "Oil change", hours: 2410.8, meter: "hobbs", date: "2026-11-10" }) },
  { name: "oil change entered on tach: the item moves to tach", input: aircraft(),
    request: req({ itemId: "mx-oil", itemLabel: "Oil change", hours: 2165.3, meter: "tach", date: "2026-11-10" }) },
  { name: "back-dated completion: the server takes it as the last done, so the preview shows it overdue", input: aircraft(),
    request: req({ itemId: "mx-xpdr", itemLabel: "Transponder test (91.413)", date: "2024-06-01" }) },
  { name: "due-soon transponder done now is current for two more years", input: aircraft(),
    request: req({ itemId: "mx-xpdr", itemLabel: "Transponder test (91.413)", date: "2026-11-15" }) },
  { name: "item with an expiry date keeps its expiry", input: aircraft(),
    request: req({ itemId: "mx-eltb", itemLabel: "ELT battery", date: "2026-11-01" }) },
  { name: "VOR check with the 91.171(d) log: due 30 days later, the entry is the page that says so", input: aircraft(),
    request: req({ itemId: "mx-vor", itemLabel: "VOR check (91.171)", date: "2026-11-16", vor }) },
  { name: "VOR check with notes and hours on tach", input: aircraft(),
    request: req({ itemId: "mx-vor", itemLabel: "VOR check (91.171)", date: "2026-11-16", hours: 2165.3,
      vor: { ...vor, place: "  Over the BOS VOR at 3,000 ft  ", bearingError: "-3°", notes: "Dual check, both receivers." } }) },
  { name: "annual linked to the entry already on the aircraft: that entry's page is the page that says so",
    input: aircraft({
      page: [{ id: "pg-af-13", logbook_id: "lb-af", page_sequence: 13 }],
      log_entry: [{ id: LINKED, logbook_id: "lb-af", page_id: "pg-af-13", entry_date: "2026-11-14", tach: 2165.0, hobbs: null,
        trust: "confirmed", signature_name: "J. Torres A&P", description: "Annual inspection completed", work_performed: null }],
    }),
    request: req({ itemId: "mx-annual", itemLabel: "Annual inspection (91.409)", date: "2026-11-14", hours: 2165.0, linkEntryId: LINKED }) },
  { name: "a VOR check writes its own entry, so a linked entry is dropped", input: aircraft(),
    request: req({ itemId: "mx-vor", itemLabel: "VOR check (91.171)", date: "2026-11-16", vor, linkEntryId: LINKED }) },
  { name: "100-hour after a tach replacement: hours on the new dial, limit on the stitched scale",
    input: aircraft({
      meter_reset: [{ meter: "tach", reset_date: "2026-10-01", prior_value: 2150.0, new_value: 0 }],
      hours_reading: [
        { id: "hr-1", reading_date: "2026-08-01", tach: 2120.0, hobbs: 2361.5, source: "manual" },
        { id: "hr-2", reading_date: "2026-09-20", tach: 2142.6, hobbs: 2386.9, source: "manual" },
        { id: "hr-3", reading_date: "2026-11-10", tach: 15.3, hobbs: 2410.8, source: "manual" },
      ],
    }),
    request: req({ itemId: "mx-100", itemLabel: "100-hour inspection (91.409)", hours: 15.3, date: "2026-11-10" }) },
  { name: "refused: a date after today", input: aircraft(),
    request: req({ itemId: "mx-annual", itemLabel: "Annual inspection (91.409)", date: "2026-11-19" }) },
  { name: "refused: no date", input: aircraft(),
    request: req({ itemId: "mx-annual", itemLabel: "Annual inspection (91.409)", date: "" }) },
  { name: "refused: negative hours", input: aircraft(),
    request: req({ itemId: "mx-100", itemLabel: "100-hour inspection (91.409)", hours: -1 }) },
  { name: "refused: VOR check without a signature", input: aircraft(),
    request: req({ itemId: "mx-vor", itemLabel: "VOR check (91.171)", vor: { ...vor, signature: "   " } }) },
  { name: "refused: a linked entry that isn't an entry id", input: aircraft(),
    request: req({ itemId: "mx-annual", itemLabel: "Annual inspection (91.409)", linkEntryId: "lb-af" }) },
  { name: "refused: VOR check without a place", input: aircraft(),
    request: req({ itemId: "mx-vor", itemLabel: "VOR check (91.171)", vor: { ...vor, place: "" } }) },
];

export function build(): string {
  const names = new Set<string>();
  const body = {
    rule: "06 M-STATUS-06/07 mark done: the mx.complete payload and the new-due preview (computeStatus after the server's write)",
    algoVersion: ALGO_VERSION,
    mutationId: ID,
    cases: cases.map((c) => {
      if (names.has(c.name)) throw new Error(`duplicate case "${c.name}"`);
      names.add(c.name);
      const today = c.today ?? TODAY;
      const problem = markDoneProblem(c.request, today);
      return {
        name: c.name, today, input: c.input, request: c.request,
        expected: problem
          ? { problem, label: null, payload: null, item: null }
          : { problem: null, label: markDoneLabel(c.request), payload: markDonePayload(ID, c.request), item: previewMarkDone(c.input, ID, c.request, today) },
      };
    }),
  };
  return JSON.stringify(body, null, 2) + "\n";
}

function committed(): string | null {
  try { return readFileSync(new URL(FILE, FIXTURES), "utf8").replace(/\r\n/g, "\n"); } catch { return null; }
}

export function stale(): boolean {
  return committed() !== build();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes("--check")) {
    if (stale()) { console.error(`Stale fixture: ${FILE}. Run the generator.`); process.exit(1); }
  } else if (stale()) {
    writeFileSync(new URL(FILE, FIXTURES), build());
  }
}
