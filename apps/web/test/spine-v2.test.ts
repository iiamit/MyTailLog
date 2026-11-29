import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addMonthsIso, aircraftBase, moveSpineCursor, spineClickHref, spineDateLabel, spineRangeHref } from "../src/lib/v2/spine";

// WEB-10 / M7: the Spine's keyboard group and its addresses (03 §7.2), and no loaded screen keeps the placeholder.

const b = { start: "1978-03-01", today: "2026-11-29", end: "2027-11-29" };

test("arrows move a year before today and a month after it; Shift moves five years or six months", () => {
  assert.equal(moveSpineCursor(null, "ArrowLeft", false, b), b.today, "the first arrow puts the cursor on today");
  assert.equal(moveSpineCursor(b.today, "ArrowLeft", false, b), "2025-11-29");
  assert.equal(moveSpineCursor(b.today, "ArrowLeft", true, b), "2021-11-29");
  assert.equal(moveSpineCursor(b.today, "ArrowRight", false, b), "2026-12-29");
  assert.equal(moveSpineCursor(b.today, "ArrowRight", true, b), "2027-05-29");
  assert.equal(moveSpineCursor("2026-06-01", "ArrowRight", false, b), b.today, "a step never jumps over today");
  assert.equal(moveSpineCursor("1979-01-01", "ArrowLeft", true, b), b.start, "clamped to the start of life");
  assert.equal(moveSpineCursor("2027-11-01", "ArrowRight", true, b), b.end, "clamped to the end of the line");
});

test("Home goes to the start of life, End to today; other keys are not the cursor's", () => {
  assert.equal(moveSpineCursor("2000-01-01", "Home", false, b), b.start);
  assert.equal(moveSpineCursor("2000-01-01", "End", false, b), b.today);
  assert.equal(moveSpineCursor("2000-01-01", "a", false, b), null);
  assert.equal(moveSpineCursor("2000-01-01", "Tab", false, b), null);
});

test("Enter before today opens the map at ±2 years; after today, Plan ahead at that date", () => {
  assert.equal(spineClickHref("/aircraft/a1", "2011-03-15", b.today), "/aircraft/a1/logbooks/map?from=2009-03-15&to=2013-03-15");
  assert.equal(spineClickHref("/aircraft/a1", "2027-03-01", b.today), "/aircraft/a1/status/plan?date=2027-03-01");
});

test("Shift+Enter ranges open the map; short ranges snap to a year around their middle", () => {
  assert.equal(spineRangeHref("/aircraft/a1", "2015-01-01", "2010-01-01"), "/aircraft/a1/logbooks/map?from=2010-01-01&to=2015-01-01");
  const short = new URL(`https://x${spineRangeHref("/aircraft/a1", "2020-06-01", "2020-07-01")}`).searchParams;
  const days = (Date.parse(short.get("to")!) - Date.parse(short.get("from")!)) / 86_400_000;
  assert.equal(days, 365);
});

test("addresses and labels", () => {
  assert.equal(aircraftBase("/aircraft/a1/logbooks/map?from=x"), "/aircraft/a1");
  assert.equal(aircraftBase("/hangar"), "");
  assert.equal(addMonthsIso("2024-01-31", 1), "2024-02-29");
  assert.equal(spineDateLabel("2011-03-15", b.today), "Mar 2011");
  assert.equal(spineDateLabel("2027-03-01", b.today), "Mar 1, 2027");
});

/**
 * Each `<Spine ...>` opening tag in full, read up to the `>` that closes it outside braces and quotes, so props
 * holding `=>` or `>` (an arrow function, a comparison) cannot end the tag early and hide a missing model.
 */
function spineTags(src: string): string[] {
  const tags: string[] = [];
  for (const m of src.matchAll(/<Spine\b/g)) {
    let depth = 0;
    let quote: string | null = null;
    let i = m.index! + m[0].length;
    for (; i < src.length; i++) {
      const c = src[i];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) break;
    }
    tags.push(src.slice(m.index!, i + 1));
  }
  return tags;
}

test("the Spine tag scan reads past arrow functions and '>' in props", () => {
  const tag = '<Spine onPick={(d) => go(d > 1)} label="a>b" />';
  assert.deepEqual(spineTags(`x ${tag} y`), [tag]);
  assert.ok(!/\bmodel=/.test(spineTags("<Spine onPick={(d) => d} />")[0]), "a placeholder with an arrow prop is still caught");
  assert.ok(/\bmodel=/.test(spineTags("<Spine onPick={(d) => d} model={m} />")[0]), "a model after an arrow prop is seen");
  assert.equal(spineTags("<SpineFor id={id} />").length, 0, "SpineFor is not a bare Spine");
});

test("the strip is one focusable group with a name, and the placeholder is for loading only", () => {
  const strip = readFileSync(fileURLToPath(new URL("../src/ui/SpineStrip.tsx", import.meta.url)), "utf8");
  assert.match(strip, /role="group"/);
  assert.match(strip, /tabIndex=\{0\}/);
  assert.match(strip, /aria-label=\{name\}/);
  // No screen passes `loading`: only a loading.tsx may draw the four grey lines.
  const app = fileURLToPath(new URL("../src/app/", import.meta.url));
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx$/.test(name) && name !== "loading.tsx") {
        const src = readFileSync(full, "utf8");
        // A Spine with neither a model nor SpineFor is the permanent placeholder this test forbids.
        for (const tag of spineTags(src)) if (!/\bmodel=/.test(tag)) offenders.push(`${full}: ${tag.slice(0, 60)}`);
        if (/<Spine\b[^>]*\bloading\b/s.test(src)) offenders.push(`${full}: loading`);
      }
    }
  };
  walk(app);
  assert.deepEqual(offenders, []);
});
