import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { nextRowIndex } from "../src/lib/v2/rowNav";
import { escapeTarget, historyModeFor } from "../src/lib/v2/urlState";
import { ROLE_LINE, switchPath } from "../src/lib/v2/switcher";
import { gPrefixPending, overlayOpen, setGPrefix, boardKeysBlocked } from "../src/ui/keys";

// WEB-22: shared j/k rows, a global Esc that drops the panel and then the selection, panels that push (03 §11.1),
// and a switcher that keeps the sub-tab. WEB-12 shares the "keys are ignored" rules.

test("j/k move one row and stop at the ends", () => {
  assert.equal(nextRowIndex(-1, 3, "j"), 0);
  assert.equal(nextRowIndex(-1, 3, "k"), 0);
  assert.equal(nextRowIndex(0, 3, "j"), 1);
  assert.equal(nextRowIndex(2, 3, "j"), 2);
  assert.equal(nextRowIndex(0, 3, "k"), 0);
  assert.equal(nextRowIndex(1, 3, "x"), 1);
  assert.equal(nextRowIndex(0, 0, "j"), -1);
});

test("Esc drops the open panel first, then the selection, and never the filters", () => {
  const p = "/aircraft/a/maintenance/ads";
  const q = (s: string) => new URLSearchParams(s);
  assert.equal(escapeTarget(p, q("ad=x&panel=record&book=engine")), `${p}?ad=x&book=engine`);
  assert.equal(escapeTarget(p, q("ad=x&book=engine")), `${p}?book=engine`);
  assert.equal(escapeTarget(p, q("book=engine&q=mag")), null);
  assert.equal(escapeTarget("/aircraft/a/logbooks/map", q("stop=e1&visit=v1&from=2001")), "/aircraft/a/logbooks/map?from=2001");
  assert.equal(escapeTarget("/aircraft/a/hours", q("panel=reading")), "/aircraft/a/hours");
  // The review desk's entry/field are focus, not a selection.
  assert.equal(escapeTarget("/aircraft/a/logbooks/review/p1", q("entry=e1&field=date")), null);
  assert.equal(historyModeFor("panel"), "push");
  assert.equal(historyModeFor("selection"), "replace");
});

const V2 = fileURLToPath(new URL("../src/app/(v2)/", import.meta.url));
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : n.endsWith(".tsx") ? [p] : [];
  });

test("links that open a panel push, so Back closes the panel (03 §11.1)", () => {
  const offenders: string[] = [];
  for (const f of files(V2)) {
    readFileSync(f, "utf8").split("\n").forEach((line, i) => {
      const m = /<Link href=\{(.*?)\}([^>]*)>/.exec(line);
      if (m && /panel=|report=1/.test(m[1]) && /\breplace\b(?!=)/.test(m[2])) offenders.push(`${relative(V2, f)}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test("the switcher keeps the section and sub-tab, never the screen's subject", () => {
  assert.equal(switchPath(["maintenance", "squawks"]), "maintenance/squawks");
  assert.equal(switchPath(["maintenance", "ads", "find"]), "maintenance/ads");
  assert.equal(switchPath(["logbooks", "entries", "e1"]), "logbooks");
  assert.equal(switchPath(["logbooks", "review", "p1"]), "logbooks/review");
  assert.equal(switchPath(["status", "item", "mx:1"]), "status");
  assert.equal(switchPath(["status", "plan"]), "status/plan");
  assert.equal(switchPath(["oil"]), "oil");
  assert.equal(switchPath(["setup"]), "status");
  assert.equal(switchPath(["__PAGE__"]), "status");
  assert.equal(switchPath([]), "status");
  assert.equal(ROLE_LINE.viewer, "you can view");
});

test("board keys are ignored after a g prefix and while a dialog or menu is open", () => {
  const ev = { defaultPrevented: false, isComposing: false };
  assert.equal(boardKeysBlocked(ev), false);
  assert.equal(boardKeysBlocked({ ...ev, defaultPrevented: true }), true, "a key Shortcuts already took");
  setGPrefix(true, Date.now());
  assert.equal(gPrefixPending(), true);
  assert.equal(boardKeysBlocked(ev), true);
  setGPrefix(false);
  assert.equal(gPrefixPending(), false);
  setGPrefix(true, Date.now() - 2000);
  assert.equal(gPrefixPending(), false, "the prefix lapses after 1.5 s");
  const doc = (dialogs: number, menus: { rects: number }[]) => ({
    querySelectorAll: (sel: string) =>
      (sel.startsWith("dialog") ? Array.from({ length: dialogs }) : menus.map((m) => ({ getClientRects: () => ({ length: m.rects }) }))) as never,
  });
  assert.equal(overlayOpen(doc(0, [])), false);
  assert.equal(overlayOpen(doc(1, [])), true);
  assert.equal(overlayOpen(doc(0, [{ rects: 1 }])), true);
  assert.equal(overlayOpen(doc(0, [{ rects: 0 }])), false, "a hidden menu does not count");
});

test("item detail answers m with its primary action", () => {
  const src = readFileSync(join(V2, "v2/aircraft/[id]/status/item/[itemKey]/page.tsx"), "utf8");
  assert.match(src, /<KeyAction keyName="m" href=\{actionHref\}/);
});
