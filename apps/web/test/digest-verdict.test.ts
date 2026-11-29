import { test } from "node:test";
import assert from "node:assert/strict";
import { reminderVerdict } from "../src/lib/notifications";
import { digestHtml } from "../src/lib/reminderEmail";
import type { Reminder } from "../src/lib/reminders";
import type { DueItem } from "../src/lib/due/engine";

// GRO-07 / G-15: the reminder email's header follows the Verdict grammar (12 §4) and the D palette.
const TODAY = "2026-11-29";
const item = (label: string, dueDate: string | null, hours?: { dueAt: number; remaining: number }): DueItem =>
  ({
    key: label, source: "maintenance", kind: "x", label, rule: "", line: null, regulatory: true, advisory: false, ifrOnly: false,
    status: "due_soon", calendar: dueDate ? { dueDate, daysLeft: 0, calendarMonthRule: false } : null,
    hours: hours ? { meter: "tach", dueAt: hours.dueAt, remaining: hours.remaining, projectedDate: null, projectionBasis: "tach_90d", estimatedMeter: false } : null,
    first: dueDate ? "calendar" : "hours", firstDate: dueDate, lastDone: null,
  }) as unknown as DueItem;
const r = (kind: Reminder["kind"], i: DueItem): Reminder => ({ itemKey: i.key, dueSignature: "s", kind, nth: 1, item: i });

test("one lapse is named with how long ago", () => {
  assert.equal(reminderVerdict([r("lapse", item("Transponder check", "2026-11-22"))], TODAY), "1 item is overdue: Transponder check lapsed 7 days ago.");
});

test("several lapses: the count, then the oldest one", () => {
  const v = reminderVerdict([r("lapse", item("Annual", "2026-11-01")), r("weekly", item("Transponder check", "2026-06-09")), r("lead", item("Oil change", "2026-12-20"))], TODAY);
  assert.equal(v, "2 items are overdue. The oldest: transponder check, lapsed 173 days ago.");
  // An AD keeps its capitals.
  assert.match(reminderVerdict([r("lapse", item("AD 2011-10-09", "2026-11-01")), r("lapse", item("Annual", "2026-11-20"))], TODAY), /The oldest: AD 2011-10-09, lapsed 28 days ago\./);
});

test("the oldest lapse counts hours lapses by when they passed, at the aircraft's rate (M7)", () => {
  // 100 h over at 0.5 h a day passed about 200 days ago, before the annual's Nov 1 date.
  const hundred = item("100-hour inspection", null, { dueAt: 2100, remaining: -100 });
  const annual = item("Annual", "2026-11-01");
  assert.equal(reminderVerdict([r("lapse", annual), r("lapse", hundred)], TODAY, 0.5),
    "2 items are overdue. The oldest: 100-hour inspection, lapsed at 2,100.0 tach.");
  // 2 h over at 0.5 h a day is 4 days ago: the annual is older.
  const recent = item("100-hour inspection", null, { dueAt: 2100, remaining: -2 });
  assert.match(reminderVerdict([r("lapse", recent), r("lapse", annual)], TODAY, 0.5), /The oldest: annual, lapsed 28 days ago\./);
  // No rate: an hours lapse can't be dated, so the dated lapse is named.
  assert.match(reminderVerdict([r("lapse", hundred), r("lapse", annual)], TODAY), /The oldest: annual, lapsed 28 days ago\./);
  // An item whose hours lapsed while its calendar limit is still ahead reads by hours, not "today".
  const both = item("Oil change", "2027-02-01", { dueAt: 2050, remaining: -5 });
  assert.equal(reminderVerdict([r("lapse", both)], TODAY, 0.5), "1 item is overdue: Oil change lapsed at 2,050.0 tach.");
});

test("nothing lapsed: Nothing tracked is overdue, then the next item", () => {
  const v = reminderVerdict([r("lead", item("Annual", "2026-12-31"))], TODAY);
  assert.equal(v, "Nothing tracked is overdue. Next: annual by Dec 31.");
});

test("the digest draws the Verdict under the title, vermilion text only when something is overdue", () => {
  const overdue = digestHtml([{ aircraftId: "a", title: "N734DM: 1 item lapsed", verdict: "1 item is overdue: Annual lapsed 7 days ago.", lines: ["x"] }]);
  assert.match(overdue, /<p data-verdict style="[^"]*color:#c42e15;">1 item is overdue: Annual lapsed 7 days ago\.<\/p>/);
  const calm = digestHtml([{ aircraftId: "a", title: "N734DM: Annual due Dec 31", verdict: "Nothing tracked is overdue. Next: annual by Dec 31.", lines: ["x"] }]);
  assert.match(calm, /<p data-verdict style="[^"]*color:#15171b;">Nothing tracked is overdue/);
  assert.ok(!calm.includes("#c42e15"), "no vermilion when nothing is overdue");
  for (const old of ["#2563eb", "#0f172a", "#f8fafc"]) assert.ok(!calm.includes(old), `old palette ${old}`);
  assert.match(calm, /#17191e/);
});
