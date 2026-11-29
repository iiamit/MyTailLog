import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LA, LA_LABEL_MIN_WIDTH, dateForX, laCurrentStop, laGeo, laMove, layoutLineAhead, monthTicks, xFor, type RingInput } from "../src/lib/v2/status";

// WEB-04: the line ahead is laid out at its measured width, drops labels below 560px, and is one composite.

const from = "2026-11-29", to = "2027-11-29";
const ring = (key: string, date: string, line = "airframe"): RingInput => ({ key, line, date, status: "current", label: `Item ${key}`, projected: false, left: "" });

test("geometry follows the measured width; unmeasured it is the 680-unit drawing", () => {
  assert.equal(laGeo().width, LA.width);
  assert.equal(laGeo(null).horizonX, LA.horizonX);
  const g = laGeo(900);
  assert.equal(g.width, 900);
  assert.equal(g.horizonX, 892);
  assert.equal(g.todayX, LA.todayX, "the name column keeps its pixels");
  assert.equal(xFor(to, from, to, g), 892);
  assert.equal(xFor(from, from, to, g), LA.todayX);
  assert.equal(dateForX(xFor("2027-05-29", from, to, g), from, to, g), "2027-05-29");
  assert.equal(monthTicks(from, to, g).at(-1)!.x, 892);
});

test("below 560px of drawing the ring labels are dropped (the due list carries them)", () => {
  const rings = [ring("a", "2027-01-15"), ring("b", "2027-06-01", "engine")];
  const narrow = layoutLineAhead(rings, ["airframe", "engine"], from, to, [], laGeo(LA_LABEL_MIN_WIDTH - 1));
  assert.equal(narrow.labels, false);
  assert.ok(narrow.rings.every((r) => r.labelX == null));
  assert.equal(narrow.more, 0, "nothing is counted as missing: the list has every item");
  const wide = layoutLineAhead(rings, ["airframe", "engine"], from, to, [], laGeo(1000));
  assert.equal(wide.labels, true);
  assert.ok(wide.rings.every((r) => r.labelX != null));
});

test("exactly one stop is tabbable: last focused, else selected ring, else selected cap, else first", () => {
  const ids = ["cap:v1", "ring:a", "ring:b"];
  const one = (cur: string | undefined) => ids.filter((id) => id === cur).length;
  assert.equal(laCurrentStop(ids, {}), "cap:v1");
  assert.equal(laCurrentStop(ids, { selected: "b" }), "ring:b");
  assert.equal(laCurrentStop(ids, { selectedCap: "v1", selected: "zz" }), "cap:v1");
  assert.equal(laCurrentStop(ids, { active: "ring:a", selected: "b" }), "ring:a");
  assert.equal(laCurrentStop(ids, { active: "ring:gone" }), "cap:v1", "a stop that left the drawing falls back");
  for (const o of [{}, { selected: "b" }, { active: "ring:a" }]) assert.equal(one(laCurrentStop(ids, o)), 1);
  assert.equal(laCurrentStop([], {}), undefined);
});

test("arrows step along time and stop at the ends; Home and End jump", () => {
  assert.equal(laMove(0, 3, "ArrowRight"), 1);
  assert.equal(laMove(2, 3, "ArrowRight"), 2);
  assert.equal(laMove(0, 3, "ArrowLeft"), 0);
  assert.equal(laMove(1, 3, "ArrowUp"), 0);
  assert.equal(laMove(1, 3, "ArrowDown"), 2);
  assert.equal(laMove(1, 3, "Home"), 0);
  assert.equal(laMove(0, 3, "End"), 2);
  assert.equal(laMove(0, 3, "a"), null);
  assert.equal(laMove(0, 0, "End"), null);
});

test("the drawing is one composite: one tab stop, arrows move along time", () => {
  const src = readFileSync(new URL("../src/ui/LineAhead.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /role="button"\s+tabIndex=\{0\}/, "no ring or cap is its own tab stop");
  assert.match(src, /tabIndex: id === current \? 0 : -1/);
  assert.match(src, /laCurrentStop\(/);
  assert.match(src, /laMove\(i, stops\.length, e\.key\)/);
  assert.match(src, /new ResizeObserver/);
  assert.match(src, /data-hit x=\{cx - 12\} y=\{y1 - 2\} width=\{24\}/, "caps have a 24px hit target");
});
