import { test } from "node:test";
import assert from "node:assert/strict";
import { pagesIn, typedAnswerMayMoveBack, usesSetupLayout, whatWeKnow } from "../src/lib/v2/setupStatus";
import type { MeterView } from "../src/lib/due/engine";

// WEB-05: /status renders W-SETUP-02 for the setup situation, and for a status-ready aircraft with nothing
// confirmed beyond the annual (03 §11.3).

const annual = (entryId: string | null) => ({
  kind: "annual",
  source: "maintenance" as const,
  lastDone: { date: "2026-07-14", hours: 4168.3, entryId, pageId: null, pageLabel: entryId ? "Airframe p. 12" : null, trust: null, signer: null },
});

test("the setup situation always uses the W-SETUP-02 layout", () => {
  assert.equal(usesSetupLayout("setup", [], []), true);
  assert.equal(usesSetupLayout("setup", [], [{ id: "e1", trust: "confirmed", replaced_by_entry_id: null }]), true);
});

test("status-ready with nothing confirmed keeps the new-aircraft layout", () => {
  assert.equal(usesSetupLayout("all_clear", [annual(null)], []), true, "typed annual, no pages");
  assert.equal(usesSetupLayout("attention", [annual(null)], [{ id: "e1", trust: "ai_read", replaced_by_entry_id: null }]), true, "AI reads do not count");
  assert.equal(usesSetupLayout("all_clear", [annual("e1")], [{ id: "e1", trust: "confirmed", replaced_by_entry_id: null }]), true, "the annual confirmed in setup is not beyond the annual");
});

test("a confirmed entry beyond the annual switches to W-STATUS-01", () => {
  const entries = [
    { id: "e1", trust: "confirmed", replaced_by_entry_id: null },
    { id: "e2", trust: "signed", replaced_by_entry_id: null },
  ];
  assert.equal(usesSetupLayout("all_clear", [annual("e1")], entries), false);
  assert.equal(usesSetupLayout("all_clear", [annual("e1")], [entries[0], { id: "e3", trust: "confirmed", replaced_by_entry_id: "e4" }]), true, "replaced entries do not count");
});

test("the other situations keep their own anatomy", () => {
  for (const s of ["in_shop", "preparing_sale", "annual_month"] as const) assert.equal(usesSetupLayout(s, [annual(null)], []), false, s);
});

test("pages in: one line per book in binder order", () => {
  const books = [{ id: "b2", type: "engine" }, { id: "b1", type: "airframe" }, { id: "b3", type: "prop" }];
  const pages = [{ logbook_id: "b1" }, { logbook_id: "b1" }, { logbook_id: "b3" }];
  assert.deepEqual(pagesIn(books, pages), [
    { type: "airframe", label: "Airframe", pages: 2 },
    { type: "engine", label: "Engine", pages: 0 },
    { type: "prop", label: "Propeller", pages: 1 },
  ]);
});

const meter = (face: number | null, source: MeterView["source"], asOf: string | null): MeterView => ({ face, stitched: face, asOf, source, readingId: null });
const fmt = (iso: string) => `[${iso}]`;

test("what we know names every source and guesses nothing", () => {
  const rows = whatWeKnow({ tach: meter(4212.4, "manual", "2026-11-28"), hobbs: meter(4680.4, "manual", "2026-11-28") }, annual(null), fmt);
  assert.deepEqual(rows, [
    { label: "Meters", value: "Tach 4212.4, hobbs 4680.4", source: "you, [2026-11-28]" },
    { label: "Last annual", value: "[2026-07-14] at 4168.3", source: "you, until its page is scanned" },
  ]);
  const confirmed = whatWeKnow({ tach: meter(null, null, null), hobbs: meter(null, null, null) }, annual("e1"), fmt);
  assert.equal(confirmed[0].value, "Not recorded yet");
  assert.equal(confirmed[1].source, "confirmed by you, Airframe p. 12");
  assert.equal(whatWeKnow({ tach: meter(null, null, null), hobbs: meter(null, null, null) }, null, fmt)[1].value, "Not given yet");
});

// W-SETUP-01: every answer can be changed after it is saved. Setup may move a last-done date earlier only to
// correct the owner's own typed answer; a confirmed entry or a recorded completion is corrected at that record.
test("the owner's typed annual may be corrected to an earlier date", () => {
  assert.equal(typedAnswerMayMoveBack(annual(null).lastDone, 0), true);
  assert.equal(typedAnswerMayMoveBack(null, 0), true, "nothing counted yet");
});

test("a date from a confirmed entry or a recorded completion is not overwritten from setup", () => {
  assert.equal(typedAnswerMayMoveBack(annual("e1").lastDone, 0), false, "confirmed logbook entry");
  assert.equal(typedAnswerMayMoveBack(annual(null).lastDone, 1), false, "a completion row drives last done");
});
