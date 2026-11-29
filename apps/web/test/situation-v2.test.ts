import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { panelClears, parseOverride, situationMenu, situationPanel } from "../src/lib/v2/situation";

// WEB-15 / 14 D4: the owner's More menu sets and clears "in the shop" and "preparing a sale"; each W-STATUS-02
// situation draws its own right leaf.

test("the More menu offers the overrides, and the way back once one is set", () => {
  assert.deepEqual(situationMenu(null, "attention", "N734DM").map((m) => [m.label, m.value]), [["It's in the shop", "in_shop"], ["I'm selling N734DM", "preparing_sale"]]);
  assert.deepEqual(situationMenu("in_shop", "in_shop", "N734DM").map((m) => m.value), [null, "preparing_sale"]);
  assert.equal(situationMenu("in_shop", "in_shop", "N734DM")[0].label, "Not in the shop any more");
  assert.equal(situationMenu("preparing_sale", "preparing_sale", "N734DM")[0].label, "Not selling any more");
  assert.deepEqual(situationMenu(null, "in_shop", "N734DM").map((m) => m.value), ["preparing_sale"], "a shop visit is cleared by the visit, not the menu");
  assert.deepEqual(situationMenu(null, "setup", "N734DM"), [], "nothing during setup");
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

test("the menu is the owner's, and the write refuses anyone else", () => {
  const page = readFileSync(new URL("../src/app/(v2)/v2/aircraft/[id]/status/page.tsx", import.meta.url), "utf8");
  assert.match(page, /\{context\.isOwner && \(\s*<SituationMenu/);
  const write = readFileSync(new URL("../src/lib/writes/aircraft.ts", import.meta.url), "utf8");
  assert.match(write, /Only the aircraft owner can change this\./);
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
