import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildDossier, type ShareExtras, type ShareInput } from "../src/lib/share/model";
import { roomDossier, roomMapView, roomSummary, scopeShareToRoom, type RoomFlags } from "../src/lib/share/roomView";
import { pageAllowed, type Room } from "../src/lib/recordRoom";

// SEC-06 and its TST-04 regression suite: a record room shows only what the owner selected (W-SHARE-01/02). One
// test per include_* flag, plus the logbook scope of the map, the Overhauls block and the dossier. Built on the
// N734DM map fixture: five books, an engine overhaul (e-32, engine book), gaps the owner has explained.

const fx = JSON.parse(readFileSync(new URL("../../../packages/shared/fixtures/map-model.json", import.meta.url), "utf8"));
const base = fx.cases.find((c: { name: string }) => c.name === "N734DM");
const { _options: _ignored, ...input } = base.input;
void _ignored;
const extras: ShareExtras = {
  aircraft: { tail_number: "N734DM", make: "Cessna", model: "172N", year: 1978, serial_number: "17269841", engine_serials: ["L-1"], prop_serials: ["P-1"] },
  ownerName: "D. Owner",
  ads: [
    { id: "ad-eng", kind: "ad", reference: "90-04-03", title: "Oil filter adapter", status: "complied", recurring: false, complied_date: "2005-01-01", complied_hours: null, reference_entry_id: "e-32" },
  ],
  squawks: [{ description: "Left brake soft", severity: "medium", reported_at: "2026-11-01T10:00:00Z", reporter_name: "R. Pilot", status: "open" }],
  components: [],
  wb: null,
};
const share: ShareInput = { input, today: base.today, extras };
const ALL = ["lb-air", "lb-eng", "lb-prop", "lb-avi", "lb-oth"];

const room = (over: Partial<RoomFlags> = {}): RoomFlags => ({
  label: "Buyer", logbook_ids: ALL, map_window: "whole_life", include_summary: true, include_scans: true,
  include_dossier: true, include_squawks: true, include_reporters: true, include_gaps_note: true, ...over,
});
const OWNER_NOTES = /asked the previous owner|no pages exist/i;
const text = (v: unknown) => JSON.stringify(v);

test("include_gaps_note: off hides the Missing section and the owner's explanations everywhere", () => {
  const on = roomMapView(share, room());
  assert.ok(on.missing?.some((l) => /asked the previous owner/.test(l)), "on: the explanation is shown");
  assert.match(text(roomDossier(share, room())), OWNER_NOTES);

  const off = roomMapView(share, room({ include_gaps_note: false }));
  assert.equal(off.missing, null, "off: no Missing section");
  assert.ok(off.model.gaps.every((g) => g.status === "open"), "off: the map draws every gap the same way");
  // Only explanations are removed: a filled or dismissed gap is still not drawn.
  assert.equal(off.model.gaps.length, on.model.gaps.length);
  const dossier = roomDossier(share, room({ include_gaps_note: false }));
  assert.ok(dossier && dossier.footnotes.some((f) => f.kind === "gap"), "the gaps themselves are still facts in the dossier");
  assert.doesNotMatch(text(dossier), OWNER_NOTES);
  assert.ok(scopeShareToRoom(share, room({ include_gaps_note: false })).input.logbook_gap!.every((g) => !g.note));
});

test("include_dossier: off removes the Overhauls block and the dossier itself", () => {
  assert.ok(roomMapView(share, room()).overhauls);
  assert.match(roomMapView(share, room()).overhauls!.engine, /tach|undated|\d{4}/);
  assert.equal(roomMapView(share, room({ include_dossier: false })).overhauls, null);
  assert.equal(roomDossier(share, room({ include_dossier: false })), null);
});

test("include_summary: off removes the summary and the due rings on the map", () => {
  assert.ok(roomSummary(share, room()));
  assert.ok(roomMapView(share, room()).model.rings.length > 0, "the fixture has due rings");
  assert.equal(roomSummary(share, room({ include_summary: false })), null);
  assert.deepEqual(roomMapView(share, room({ include_summary: false })).model.rings, []);
});

test("include_squawks: off removes open squawks from the summary", () => {
  assert.equal(roomSummary(share, room())!.squawks.length, 1);
  const off = roomSummary(share, room({ include_squawks: false, include_reporters: false }))!;
  assert.equal(off.squawksShown, false);
  assert.deepEqual(off.squawks, []);
});

test("include_reporters: off keeps the squawk but not who reported it (and never without squawks)", () => {
  assert.equal(roomSummary(share, room())!.squawks[0].reporter, "R. Pilot");
  assert.equal(roomSummary(share, room({ include_reporters: false }))!.squawks[0].reporter, null);
  assert.deepEqual(roomSummary(share, room({ include_squawks: false, include_reporters: true }))!.squawks, []);
});

test("include_scans: off removes every page link and refuses the page route", () => {
  assert.equal(roomMapView(share, room()).scanLinks, true);
  assert.equal(roomMapView(share, room({ include_scans: false })).scanLinks, false);
  const r = { ...room({ include_scans: false }), id: "r", aircraft_id: "ac", document_ids: [], expires_at: "2099-01-01", revoked_at: null, audience: "buyer", cover: "map", created_at: "2026-01-01" } as Room;
  assert.equal(pageAllowed(r, { aircraft_id: "ac", logbook_id: "lb-eng" }), false);
  assert.equal(pageAllowed({ ...r, include_scans: true }, { aircraft_id: "ac", logbook_id: "lb-eng" }), true);
});

test("logbook_ids: an airframe-only room's map, Overhauls and dossier hold nothing from the engine log", () => {
  const whole = buildDossier(share);
  assert.match(whole.engine.lastOverhaul ?? "", /\d/, "the whole aircraft has an engine overhaul");
  const air = room({ logbook_ids: ["lb-air"] });
  const view = roomMapView(share, air);
  assert.deepEqual(view.model.lines.map((l) => l.logbook), ["airframe"]);
  assert.equal(view.overhauls!.engine, "none in the confirmed entries.");
  assert.ok(view.missing!.every((l) => l.startsWith("Airframe")), "only the airframe's gaps are listed");
  const dossier = roomDossier(share, air)!;
  assert.equal(dossier.engine.lastOverhaul, null);
  assert.deepEqual(dossier.coverage.map((c) => c.logbook), ["Airframe"]);
  assert.deepEqual([...new Set(dossier.map.lines.map((l) => l.logbook))], ["airframe"]);
  assert.doesNotMatch(text(dossier.footnotes), /Lycoming|Engine overhaul/);
  // The AD's compliance is aircraft-level and stays; its proof page in the engine log is not cited.
  assert.equal(dossier.ads[0].status, "Complied");
  assert.equal(dossier.ads[0].page, null);
});

test("logbook_ids: an engine-only room keeps the engine overhaul and drops the airframe", () => {
  const eng = room({ logbook_ids: ["lb-eng"] });
  assert.match(roomMapView(share, eng).overhauls!.engine, /\d/);
  const dossier = roomDossier(share, eng)!;
  assert.deepEqual(dossier.coverage.map((c) => c.logbook), ["Engine"]);
  assert.ok(dossier.map.gaps.every((g) => g.logbook === "engine"));
});

test("logbook_ids: meters and the line-ahead window stay aircraft-wide; only entries, pages and gaps are scoped", () => {
  // March 2026, before the owner's tach log: the current tach is the last confirmed entry's (airframe and prop, July
  // 2025), and the annual signed in the airframe log is due in the future (July 2026).
  const early: ShareInput = { input: { ...input, hours_reading: [] }, today: "2026-03-01", extras };
  const whole = buildDossier(early);
  assert.match(whole.meters, /^tach 4,159\.5, read Jul 20, 2025$/);
  const all = roomMapView(early, room({ map_window: "line_ahead" })).model.range;
  assert.equal(all.to, "2026-08-14", "the whole aircraft's window ends at the annual + 14 days");
  for (const ids of [["lb-air"], ["lb-eng"], ["lb-prop"]]) {
    const r = room({ logbook_ids: ids, map_window: "line_ahead" });
    // The header's current hours are the aircraft's, not the last reading in a shared book.
    assert.equal(roomDossier(early, r)!.meters, whole.meters, `${ids}: dossier meters`);
    // The window ends at the aircraft's annual + 14 days, even when the annual is signed in a book left out.
    assert.deepEqual(roomMapView(early, r).model.range, all, `${ids}: line-ahead window`);
    // No entry text, signer or page from the dropped books comes along with the readings.
    const scoped = scopeShareToRoom(early, r);
    assert.ok(scoped.input.log_entry!.every((e) => ids.includes(e.logbook_id)));
    for (const h of scoped.input.hours_reading!)
      assert.deepEqual(Object.keys(h).sort(), ["airframe", "hobbs", "id", "reading_date", "source", "tach"]);
  }
  // An engine-only room's "hours since overhaul" is measured to the aircraft's current tach.
  assert.equal(roomDossier(early, room({ logbook_ids: ["lb-eng"] }))!.engine.since, whole.engine.since);
});

// --- The record room's page and routes use these functions (a revert of the wiring fails here) --------------------

const app = (p: string) => readFileSync(new URL(`../src/app/(v1)/r/[token]/${p}`, import.meta.url), "utf8");

test("the room page and its summary and dossier routes build through roomView, never the unscoped builders", () => {
  const files = { page: app("page.tsx"), summary: app("summary/route.ts"), dossier: app("dossier/route.ts") };
  assert.match(files.page, /roomMapView\(share, room\)/);
  assert.match(files.page, /roomSummary\(share, room\)/);
  assert.match(files.summary, /roomSummary\(r\.share, r\.room\)/);
  assert.match(files.dossier, /roomDossier\(r\.share, r\.room\)/);
  for (const [name, src] of Object.entries(files)) {
    assert.doesNotMatch(src, /\bbuild(Dossier|Summary)\s*\(/, `${name} calls an unscoped builder`);
    assert.doesNotMatch(src, /import\s*\{[^}]*\bbuild(Dossier|Summary)\b[^}]*\}\s*from\s*["']@\/lib\/share\/model["']/, `${name} imports an unscoped builder`);
  }
  // The page's own roomMap call is only for the year range of the whole-life map, over the room's books.
  for (const m of files.page.matchAll(/\broomMap\(([^)]*)\)/g)) assert.match(m[1], /^share, \{ \.\.\.room, map_window: "whole_life" \}$/);
});

test("document-derived history is shared only when every source document is selected", () => {
  const withHistory: ShareInput = { ...share, extras: { ...share.extras, documentEvents: [{ id: "event", event_kind: "alteration", event_date: "1990-01-02", title: "Private alteration", description: "From two source files", source_document_ids: ["front", "back"], citations: [{ document_id: "back", page: 1, quote: "Private work" }], linked_entry_id: null }] } };
  assert.deepEqual(scopeShareToRoom(withHistory, room()).extras.documentEvents, []);
  assert.deepEqual(scopeShareToRoom(withHistory, { ...room(), document_ids: ["front"] }).extras.documentEvents, []);
  assert.equal(scopeShareToRoom(withHistory, { ...room(), document_ids: ["front", "back"] }).extras.documentEvents?.length, 1);
});
