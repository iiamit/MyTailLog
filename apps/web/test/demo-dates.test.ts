import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEMO_ANCHOR, DEMO_PIVOT, demoDay, demoKey, demoShiftDays, demoTimestamp } from "../src/lib/demoDates";

// M7: the demo aircraft's story is seeded relative to today, the same way in SQL and in the pages script.

test("recent story dates move forward by the days since the anchor; old history keeps its dates", () => {
  assert.equal(demoShiftDays(DEMO_ANCHOR), 0);
  assert.equal(demoShiftDays("2026-01-01"), 0, "never moves backwards");
  assert.equal(demoShiftDays("2027-11-18"), 365);
  assert.equal(demoDay("2025-07-20", "2027-11-18"), "2026-07-20");
  assert.equal(demoDay("2025-07-20", DEMO_ANCHOR), "2025-07-20");
  assert.equal(demoDay("1998-04-18", "2030-01-01"), "1998-04-18");
  assert.equal(demoKey("airframe:2025-07-20", "2027-11-18"), "airframe:2026-07-20");
  assert.equal(demoKey("new:af:2026-07-18", "2027-11-18"), "new:af:2026-07-18", "new-entry keys are ids");
  assert.equal(demoTimestamp("2026-11-12T15:05:00Z", "2026-11-28"), "2026-11-22T15:05:00Z");
});

test("seed-demo.sql uses the same anchor and pivot and shifts every recent date", () => {
  const sql = readFileSync(new URL("../scripts/seed-demo.sql", import.meta.url), "utf8");
  assert.ok(sql.includes(`date '${DEMO_PIVOT}'`), "pivot matches");
  assert.ok(sql.includes(`current_date - date '${DEMO_ANCHOR}'`), "anchor matches");
  const body = sql.slice(sql.indexOf("do $$"));
  const literals = [...body.matchAll(/(?<!demo_day\()'(\d{4})-(\d{2})-(\d{2})'/g)];
  // Only pre-2019 history and AD numbers (which look like dates) stay literal.
  for (const m of literals) assert.ok(+m[1] < 2019 || +m[2] > 12, `unshifted recent date ${m[0]}`);
  assert.ok(!/Feb 2027/.test(body), "no fixed expiry month in the copy");
  const pages = readFileSync(new URL("../scripts/seed-demo-pages.ts", import.meta.url), "utf8");
  assert.match(pages, /demoDay\(d, today\)/);
  assert.match(pages, /demoKey\(c\[1\], today\)/);
});
