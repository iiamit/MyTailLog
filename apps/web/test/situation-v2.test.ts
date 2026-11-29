import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { annualVisitParam, entriesThatMoved, openGaps, panelClears, parseOverride, situationMenu, situationPanel } from "../src/lib/v2/situation";
import { setSituation } from "../src/lib/writes/aircraft";
import type { DueItem } from "../src/lib/due/engine";

// WEB-15 / 14 D4: the owner's More menu sets and clears "in the shop" and "preparing a sale"; each W-STATUS-02
// situation draws its own right leaf.

const owner = { isOwner: true };

test("the More menu offers the overrides, and the way back once one is set", () => {
  assert.deepEqual(situationMenu(null, "attention", "N734DM", owner).map((m) => [m.label, m.value]), [["It's in the shop", "in_shop"], ["I'm selling N734DM", "preparing_sale"]]);
  assert.deepEqual(situationMenu("in_shop", "in_shop", "N734DM", owner).map((m) => m.value), [null, "preparing_sale"]);
  assert.equal(situationMenu("in_shop", "in_shop", "N734DM", owner)[0].label, "Not in the shop any more");
  assert.equal(situationMenu("preparing_sale", "preparing_sale", "N734DM", owner)[0].label, "Not selling any more");
  assert.deepEqual(situationMenu(null, "in_shop", "N734DM", owner).map((m) => m.value), ["preparing_sale"], "a shop visit is cleared by the visit, not the menu");
  assert.deepEqual(situationMenu(null, "setup", "N734DM", owner), [], "nothing during setup");
});

test("each situation but attention and setup draws its own right leaf", () => {
  for (const s of ["in_shop", "preparing_sale", "annual_month", "all_clear"] as const) assert.equal(situationPanel(s), s);
  assert.equal(situationPanel("attention"), null);
  assert.equal(situationPanel("setup"), null);
});

test("form values parse to an override, a clear, or nothing", () => {
  assert.equal(parseOverride("in_shop"), "in_shop");
  assert.equal(parseOverride("preparing_sale"), "preparing_sale");
  assert.equal(parseOverride("none"), null);
  assert.equal(parseOverride("airworthy"), undefined);
});

test("the menu is the owner's: editors and viewers are offered nothing", () => {
  for (const situation of ["attention", "all_clear", "in_shop", "preparing_sale", "annual_month"] as const)
    for (const override of [null, "in_shop", "preparing_sale"] as const)
      assert.deepEqual(situationMenu(override, situation, "N734DM", { isOwner: false }), [], `${situation}/${override}`);
});

/** The aircraft row setSituation reads; any write past the owner check would reach `rpc`/`update`, which fail the test. */
function fakeDb(ownerId: string) {
  const row = { id: "a1", owner_id: ownerId, updated_at: "2026-11-29T00:00:00Z", situation_override: null };
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: row, error: null }), update: () => { throw new Error("wrote"); } };
  return { from: () => chain, rpc: () => { throw new Error("wrote"); } } as never;
}

test("setSituation refuses anyone but the owner before writing", async () => {
  const res = await setSituation(fakeDb("owner-1"), { aircraftId: "a1", userId: "editor-2" }, { situation: "in_shop" });
  assert.deepEqual(res, { status: "error", message: "Only the aircraft owner can change this.", httpStatus: 403 });
});

test("a panel clears only the override that caused its situation", () => {
  // A sale override plus a visit marked in the shop: the engine shows in_shop. The panel must not offer to clear,
  // or posting "none" would silently drop the sale.
  assert.equal(panelClears("preparing_sale", "in_shop"), false);
  assert.equal(panelClears("in_shop", "preparing_sale"), false);
  assert.equal(panelClears("in_shop", "in_shop"), true);
  assert.equal(panelClears("preparing_sale", "preparing_sale"), true);
  assert.equal(panelClears(null, "in_shop"), false, "a visit-set situation is cleared by the visit");
  const src = readFileSync(new URL("../src/app/(v2)/v2/aircraft/[id]/status/Situation.tsx", import.meta.url), "utf8");
  assert.match(src, /isOwner && panelClears\(override, snap\.situation\)/, "the panel's clear control is gated by panelClears");
});

const moved = (key: string, label: string, done: string | null, extra: Partial<NonNullable<DueItem["lastDone"]>> = {}, firstDate: string | null = "2027-11-20") => ({
  key, label, firstDate,
  lastDone: done === null ? null : { date: done, hours: null, entryId: `e-${key}`, pageId: "p", pageLabel: "AF 12", trust: "confirmed" as const, signer: null, ...extra },
});

test("all clear lists only entries that moved a due date in the last 30 days, newest first", () => {
  const today = "2026-11-29";
  const out = entriesThatMoved([
    moved("annual", "Annual inspection", "2026-11-20"),
    moved("elt", "ELT inspection", "2026-11-25", {}, "2027-11-25"),
    moved("old", "Transponder check", "2026-10-01"),
    moved("ai", "Pitot-static check", "2026-11-26", { trust: "ai_read" }),
    moved("noentry", "Oil change", "2026-11-27", { entryId: null }),
    moved("never", "Compass swing", null),
    moved("future", "VOR check", "2026-12-01"),
  ], today);
  assert.deepEqual(out.map((m) => [m.label, m.doneDate, m.nextDue, m.entryId]), [
    ["ELT inspection", "2026-11-25", "2027-11-25", "e-elt"],
    ["Annual inspection", "2026-11-20", "2027-11-20", "e-annual"],
  ]);
  assert.deepEqual(entriesThatMoved([], today), [], "an oil top-off with no item behind it is never listed");
});

test("annual month books the suggested visit the annual rides in, or none", () => {
  const visit = (key: string, items: string[]) => ({ suggestionKey: key, items: items.map((k) => ({ key: k, earlyBy: null, status: "current" as const, done: false })) });
  const snap = { visits: { suggested: [visit("v1", ["mx:elt"]), visit("v2", ["mx:elt", "mx:annual"])] } };
  assert.equal(annualVisitParam(snap, "mx:annual"), "sugg:v2");
  assert.equal(annualVisitParam(snap, "mx:transponder"), null);
  assert.equal(annualVisitParam(snap, undefined), null);
  assert.equal(annualVisitParam({ visits: { suggested: [] } }, "mx:annual"), null);
});

test("open gaps: only unexplained ones count, and the longest is named", () => {
  const gap = (id: string, from: string, to: string, status = "open") => ({ id, logbook_id: "b", from_date: from, to_date: to, status });
  const r = openGaps([gap("a", "2001-01-01", "2002-01-01"), gap("b", "1990-01-01", "1999-01-01", "explained"), gap("c", "2005-01-01", "2009-06-01")]);
  assert.equal(r.count, 2);
  assert.equal(r.longest?.id, "c");
  assert.deepEqual(openGaps(undefined), { count: 0, longest: null });
});
