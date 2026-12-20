import { test } from "node:test";
import assert from "node:assert/strict";
import {
  meterForItem,
  sortStatusItems,
  daysUntil,
  hoursRemaining,
  statusCountdown,
  type StatusItem,
} from "../src/lib/status";
test("maintenance meter defaults and explicit overrides match the editor", () => {
  assert.equal(meterForItem("oil_change"), "hobbs");
  for (const kind of ["annual", "hundred_hour", "engine_tbo", "prop_overhaul", "other"]) {
    assert.equal(meterForItem(kind), "tach");
  }
  assert.equal(meterForItem("oil_change", "tach"), "tach");
  assert.equal(meterForItem("annual", "airframe"), "airframe");
  assert.equal(meterForItem("hundred_hour", "hobbs"), "hobbs");
});

// --- sortStatusItems -------------------------------------------------------
test("sortStatusItems: orders by urgency rank, then soonest next-due date", () => {
  const items = [
    { urgency: "upcoming" as const, nextDueDate: "2030-01-01" },
    { urgency: "overdue" as const, nextDueDate: "2020-06-01" },
    { urgency: "overdue" as const, nextDueDate: "2020-01-01" },
    { urgency: "due_soon" as const, nextDueDate: "2026-01-01" },
    { urgency: "none" as const, nextDueDate: null },
  ];
  const sorted = sortStatusItems(items);
  assert.deepEqual(
    sorted.map((s) => [s.urgency, s.nextDueDate]),
    [
      ["overdue", "2020-01-01"], // overdue, earliest date first
      ["overdue", "2020-06-01"],
      ["due_soon", "2026-01-01"],
      ["upcoming", "2030-01-01"],
      ["none", null], // null date sorts last within its rank
    ],
  );
});

test("sortStatusItems: null next-due date sorts after real dates in the same rank", () => {
  const sorted = sortStatusItems([
    { urgency: "upcoming" as const, nextDueDate: null },
    { urgency: "upcoming" as const, nextDueDate: "2040-01-01" },
  ]);
  assert.deepEqual(sorted.map((s) => s.nextDueDate), ["2040-01-01", null]);
});

test("sortStatusItems: does not mutate the input array", () => {
  const input = [
    { urgency: "upcoming" as const, nextDueDate: "2030-01-01" },
    { urgency: "overdue" as const, nextDueDate: "2020-01-01" },
  ];
  sortStatusItems(input);
  assert.equal(input[0].urgency, "upcoming"); // original order intact
});

// --- daysUntil -------------------------------------------------------------
const TODAY = new Date("2026-07-21T12:00:00Z");
test("daysUntil: positive for a future date, negative for past, zero for today", () => {
  assert.equal(daysUntil("2026-07-31", TODAY), 10);
  assert.equal(daysUntil("2026-07-11", TODAY), -10);
  assert.equal(daysUntil("2026-07-21", TODAY), 0);
});

test("daysUntil: null date → null", () => {
  assert.equal(daysUntil(null, TODAY), null);
});

// --- hoursRemaining --------------------------------------------------------
test("hoursRemaining: next-due minus current, rounded to one decimal", () => {
  assert.equal(hoursRemaining(4200, 4150), 50);
  assert.equal(hoursRemaining(4150, 4200), -50); // overdue → negative
  assert.equal(hoursRemaining(4200.7, 4141.6), 59.1); // floating rounding
});

test("hoursRemaining: null when either operand is null", () => {
  assert.equal(hoursRemaining(null, 4150), null);
  assert.equal(hoursRemaining(4200, null), null);
  assert.equal(hoursRemaining(null, null), null);
});

test("mixed-limit readouts keep both axes and lead with the breached limit", () => {
  const base = { kind: "engine_tbo", nextDueForItem: 100, currentForItem: 100.4, hoursUnreliable: false } as StatusItem;
  const item = { ...base, nextDueDate: "2026-03-02" };
  const today = new Date("2026-01-01T23:59:00Z");
  assert.deepEqual(statusCountdown(item, today), { days: 60, hours: -0.4, unit: "hours", text: "0.4h over · 60d" });
  assert.equal(statusCountdown({ ...item, nextDueDate: "2025-12-31", currentForItem: 50 }, today).text, "1d over · 50h");
  assert.equal(statusCountdown({ ...item, currentForItem: 100 }, today).text, "0h due · 60d");
  assert.equal(statusCountdown({ ...item, nextDueDate: "2026-12-31", currentForItem: 95 }, today).unit, "hours");
  assert.equal(statusCountdown({ ...item, currentForItem: null }, today).text, "60d · hours unknown");
  assert.equal(statusCountdown({ ...item, hoursUnreliable: true }, today).text, "60d · check reading");
});
