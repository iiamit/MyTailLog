import { test } from "node:test";
import assert from "node:assert/strict";
import { ADD_MENU } from "../src/lib/v2/addMenu";
import {
  leftWords, lowerReading, movedLine, oilQuarts, parseMeter, savedMessage, stepMeter, validateFlight, whatMoves,
} from "../src/lib/v2/logFlight";
import type { DueItem } from "../src/lib/due/engine";

// WEB-13: the Add menu is C6's six items in order, and the Log a flight dialog's preview and warnings.

test("the Add menu is C6's six items, in this order, with their keys", () => {
  assert.deepEqual(
    ADD_MENU.map((i) => `${i.key} ${i.label} → ${i.dialog ? `dialog:${i.dialog}` : i.path}`),
    [
      "F Log a flight → dialog:flight",
      "O Add oil → dialog:oil",
      "P Scan logbook pages → logbooks/add",
      "S Report a squawk → maintenance/squawks?panel=new",
      "D Add a document → documents?panel=new",
      "W Write a logbook entry → logbooks/entries/new",
    ],
  );
});

const hoursItem = (key: string, label: string, meter: "tach" | "hobbs" | "airframe", remaining: number) =>
  ({ key, label, hours: { meter, dueAt: 0, remaining, projectedDate: null, projectionBasis: "none", estimatedMeter: false } }) as unknown as Pick<DueItem, "key" | "label" | "hours">;
const meters = { tach: { face: 1000, asOf: "2026-11-20" }, hobbs: { face: 1500, asOf: "2026-11-20" }, airframe: { face: null, asOf: null } };

test("what moves: only items counted on the meter typed, before and after, closest first", () => {
  const items = [
    hoursItem("mx:oil", "Oil change", "tach", 40),
    hoursItem("mx:100", "100-hour", "tach", 95.5),
    hoursItem("mx:h", "Hobbs thing", "hobbs", 10),
    hoursItem("mx:af", "Airframe thing", "airframe", 10),
    { key: "mx:cal", label: "Annual", hours: null } as Pick<DueItem, "key" | "label" | "hours">,
  ];
  const moved = whatMoves(meters, items, { tach: 1010, hobbs: null });
  assert.deepEqual(moved.map(movedLine), ["Oil change: 40.0 h away, now 30.0 h away", "100-hour: 95.5 h away, now 85.5 h away"]);
  assert.deepEqual(whatMoves(meters, items, { tach: 1000, hobbs: null }), [], "the same reading moves nothing");
  assert.deepEqual(whatMoves(meters, items, { tach: 1045, hobbs: 1501.5 }).map(movedLine), [
    "Oil change: 40.0 h away, now 5.0 h over",
    "Hobbs thing: 10.0 h away, now 8.5 h away",
    "100-hour: 95.5 h away, now 50.5 h away",
  ]);
  assert.equal(savedMessage(moved), "Saved. Oil change now 30.0 h away.");
  assert.equal(savedMessage([]), "Saved.");
});

test("a reading lower than the last one is caught; validation and parsing", () => {
  assert.deepEqual(lowerReading(meters, { tach: 999.9, hobbs: null }), { meter: "tach", last: 1000, asOf: "2026-11-20" });
  assert.deepEqual(lowerReading(meters, { tach: 1001, hobbs: 1400 }), { meter: "hobbs", last: 1500, asOf: "2026-11-20" });
  assert.equal(lowerReading(meters, { tach: 1000, hobbs: null }), null);
  assert.equal(lowerReading({ tach: { face: null, asOf: null } }, { tach: 1, hobbs: null }), null);
  assert.equal(validateFlight({ tach: null, hobbs: null }), "Enter the tach, the hobbs, or both.");
  assert.equal(validateFlight({ tach: null, hobbs: 2 }), null);
  assert.equal(parseMeter(" 1234,56 "), 1234.6);
  assert.equal(parseMeter(""), null);
  assert.equal(parseMeter("-1"), "invalid");
  assert.equal(parseMeter("abc"), "invalid");
  assert.equal(stepMeter(null, 1000, 0.1), 1000.1);
  assert.equal(stepMeter(1000.1, 1000, -0.1), 1000);
  assert.equal(stepMeter(0, null, -0.1), 0);
  assert.equal(leftWords(-2.25), "2.3 h over");
  assert.equal(oilQuarts("2", ""), 2);
  assert.equal(oilQuarts("other", "1.5"), 1.5);
  assert.equal(oilQuarts("other", ""), "invalid");
  assert.equal(oilQuarts("other", "40"), "invalid");
});
