import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { oldestOverdue, type DueItem } from "../src/lib/due/engine";

// M7 (d) / 12 §4 verdict.overdue.many / 14 C11: with several items overdue the Verdict names the oldest lapse.

const item = (key: string, label: string, daysLeft: number | null, hoursRemaining: number | null) =>
  ({
    key, label, status: "overdue",
    calendar: daysLeft == null ? null : { dueDate: "2026-01-01", daysLeft, calendarMonthRule: false },
    hours: hoursRemaining == null ? null : { remaining: hoursRemaining },
  }) as unknown as DueItem;

test("the oldest overdue item is the longest calendar lapse, then the most hours over", () => {
  const a = item("a", "Annual inspection", -10, null);
  const t = item("t", "Transponder check", -173, null);
  const o = item("o", "Oil change", null, -30);
  assert.equal(oldestOverdue([a, t, o]).key, "t");
  assert.equal(oldestOverdue([o, a]).key, "a", "a calendar lapse outranks an hours lapse");
  assert.equal(oldestOverdue([item("x", "X", null, -2), item("y", "Y", null, -9)]).key, "y");
  assert.equal(oldestOverdue([item("p", "P", -5, null), item("q", "Q", -5, null)]).key, "p", "ties keep list order");
  assert.equal(oldestOverdue([item("h", "H", 20, -4), item("d", "D", -1, null)]).key, "d", "an hours-only lapse with calendar time left ranks as hours");
});

test("the shared verdict fixture names the oldest lapse for several overdue items", () => {
  const fx = readFileSync(new URL("../../../packages/shared/fixtures/verdict.json", import.meta.url), "utf8");
  assert.ok(!fx.includes('"text": "3 items are overdue."'), "the bare count is gone");
  assert.match(fx, /"text": "3 items are overdue\. The oldest: [^,]+, lapsed \d+ days? ago\."/);
});
