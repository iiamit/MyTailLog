import { test } from "node:test";
import assert from "node:assert/strict";
import { latestLocalToday, pickSetupRequest, validPastDate } from "../src/lib/writes/setup";

// NAT-02: POST /api/aircraft/{id}/setup is the phones' first setup (M-HANGAR-03). It writes through the same
// lib/writes/setup functions as the web's setup actions, and refuses what the web form refuses.

test("meters: tach, hobbs or both, never negative, never neither", () => {
  assert.deepEqual(pickSetupRequest({ meters: { tach: 4214.8 } }), { meters: { tach: 4214.8, hobbs: null } });
  assert.deepEqual(pickSetupRequest({ meters: { tach: null, hobbs: 1820.2 } }), { meters: { tach: null, hobbs: 1820.2 } });
  assert.deepEqual(pickSetupRequest({ meters: {} }), { error: "Enter the tach, the hobbs, or both." });
  assert.deepEqual(pickSetupRequest({ meters: { tach: -1 } }), { error: "Readings are zero or more." });
  assert.deepEqual(pickSetupRequest({ meters: { tach: "12" } }), { error: "Readings are zero or more." });
});

test("item: only the seeded Part 91 kinds, a real date, never in the future", () => {
  assert.deepEqual(pickSetupRequest({ item: { kind: "annual", date: "2026-03-31" } }), { item: { kind: "annual", date: "2026-03-31", correct: false } });
  assert.deepEqual(pickSetupRequest({ item: { kind: "elt", date: "2026-03-01", correct: true } }), { item: { kind: "elt", date: "2026-03-01", correct: true } });
  assert.deepEqual(pickSetupRequest({ item: { kind: "oil_change", date: "2026-03-01" } }), { error: "Unknown item." });
  assert.deepEqual(pickSetupRequest({ item: { kind: "annual", date: "2026-02-30" } }), { error: "Pick a valid date on or before today." });
  assert.deepEqual(pickSetupRequest({ item: { kind: "annual", date: "2999-01-01" } }), { error: "Pick a valid date on or before today." });
});

test("one thing at a time, and nothing else", () => {
  assert.ok("error" in pickSetupRequest({ meters: { tach: 1 }, item: { kind: "annual", date: "2026-01-01" } }));
  assert.ok("error" in pickSetupRequest({}));
  assert.ok("error" in pickSetupRequest(null));
  assert.ok("error" in pickSetupRequest([]));
});

test("validPastDate caps at today and rejects impossible dates", () => {
  assert.equal(validPastDate("2026-11-29", "2026-11-29"), true);
  assert.equal(validPastDate("2026-11-30", "2026-11-29"), false);
  assert.equal(validPastDate("2026-04-31", "2026-11-29"), false);
  assert.equal(validPastDate("26-04-01", "2026-11-29"), false);
});

test("today is the phone's local day east of UTC too, never later than UTC+14", () => {
  // 10:30 UTC on 29 Nov is already 30 Nov in Auckland (UTC+13) and Kiritimati (UTC+14).
  assert.equal(latestLocalToday(new Date("2026-11-29T10:30:00Z")), "2026-11-30");
  assert.equal(latestLocalToday(new Date("2026-11-29T09:30:00Z")), "2026-11-29");
  assert.equal(validPastDate("2026-11-30", latestLocalToday(new Date("2026-11-29T10:30:00Z"))), true);
  assert.equal(validPastDate("2026-11-30", latestLocalToday(new Date("2026-11-29T23:59:00Z"))), true);
  assert.equal(validPastDate("2026-12-01", latestLocalToday(new Date("2026-11-29T23:59:00Z"))), false);
});
