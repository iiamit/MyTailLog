import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getCurrentTach,
  getCurrentMeters,
  getCurrentHours,
  getHoursAnomalies,
  getLatestMfbReading,
  toReadings,
  currentMetersFrom,
  type EntryRowLite,
  type HoursRowLite,
} from "../src/lib/aircraftHours";
import type { MeterReset } from "../src/lib/hobbsTach";

test("meter query failures cannot become an empty or partially assessed reading history", async () => {
  for (const failedTable of ["log_entry", "hours_reading", "meter_reset"]) {
    const client = {
      from(table: string) {
        const result = { data: [], error: table === failedTable ? { message: "offline" } : null };
        const ordered = Object.assign(Promise.resolve(result), { range: () => Promise.resolve(result) });
        return { select: () => ({ eq: () => Object.assign(Promise.resolve(result), { order: () => ordered }) }) };
      },
    } as unknown as Parameters<typeof getCurrentMeters>[0];
    await assert.rejects(() => getCurrentMeters(client, "aircraft"), /Could not load/);
  }
});

// The async entry points take a Supabase client and do I/O, so they stay smoke
// checks. But toReadings() and currentMetersFrom() are PURE and are now a shared
// API: the native app (apps/mobile) calls them with rows out of its own SQLite
// mirror so the phone and the web derive "current hours" from one implementation.
// That makes them a seam between two apps, and worth real coverage.

test("aircraftHours: exports the expected DB-backed entry points as functions", () => {
  for (const fn of [
    getCurrentTach,
    getCurrentMeters,
    getCurrentHours,
    getHoursAnomalies,
    getLatestMfbReading,
  ]) {
    assert.equal(typeof fn, "function");
  }
});

const entry = (o: Partial<EntryRowLite> = {}): EntryRowLite => ({
  id: "e1",
  entry_date: "2026-07-01",
  hobbs: null,
  tach: 1000,
  airframe: null,
  hours_reviewed_at: null,
  trust: "confirmed",
  replaced_by_entry_id: null,
  ...o,
});

test("superseded signed entries no longer contribute meter readings", () => {
  const rows = toReadings([
    entry({ id: "old", tach: 1900, authored_superseded_by: "new" }),
    entry({ id: "new", tach: 1200 }),
  ], []);
  assert.deepEqual(rows.map((r) => r.id), ["new"]);
});

test("v1 current tach ignores an unconfirmed AI-read entry and a replaced one (09 §3.1)", () => {
  // The AI misread 4256 as 9256 on a page the owner hasn't confirmed.
  const raw = toReadings([
    entry({ id: "ok", entry_date: "2026-06-01", tach: 4250 }),
    entry({ id: "ai", entry_date: "2026-07-01", tach: 9256, trust: "ai_read" }),
    entry({ id: "old", entry_date: "2026-07-02", tach: 9999, replaced_by_entry_id: "ok" }),
  ], []);
  assert.deepEqual(raw.map((r) => r.id), ["ok"]);
  assert.equal(currentMetersFrom(raw, []).tach.tach, 4250);
  // Signed entries count like confirmed ones.
  assert.deepEqual(toReadings([entry({ id: "s", trust: "signed" })], []).map((r) => r.id), ["s"]);
});

test("an aircraft with 1,500 readings returns all of them, paged past the 1,000-row cap", async () => {
  const rows = Array.from({ length: 1500 }, (_, i) => ({
    id: `r${String(i).padStart(5, "0")}`, reading_date: `2020-01-01`, hobbs: null, tach: 1000 + i, airframe: null,
    hours_reviewed_at: null, source: "myflightbook",
  }));
  rows[1499].reading_date = "2026-07-01"; // the newest reading is the 1,500th row
  const ranges: [number, number][] = [];
  const client = {
    from(table: string) {
      const data = table === "hours_reading" ? rows : [];
      const q = {
        select: () => q, eq: () => q,
        order: () => Object.assign(Promise.resolve({ data: data.slice(0, 1000), error: null }), {
          // PostgREST answers at most 1,000 rows however much is asked for.
          range: (from: number, to: number) => (table === "hours_reading" && ranges.push([from, to]),
            Promise.resolve({ data: data.slice(from, Math.min(to + 1, from + 1000)), error: null })),
        }),
      };
      return q;
    },
  } as unknown as Parameters<typeof getCurrentMeters>[0];
  const meters = await getCurrentMeters(client, "aircraft");
  assert.equal(meters.tach.tach, 2499);
  assert.deepEqual(ranges, [[0, 999], [1000, 1999]]);
});

const reading = (o: Partial<HoursRowLite> = {}): HoursRowLite => ({
  id: "r1",
  reading_date: "2026-07-10",
  hobbs: 500,
  tach: null,
  airframe: null,
  hours_reviewed_at: null,
  source: "myflightbook",
  ...o,
});

// --- toReadings -------------------------------------------------------------

test("toReadings: a log entry becomes an `entry` reading", () => {
  const [r] = toReadings([entry()], []);
  assert.equal(r.source, "entry");
  assert.equal(r.date, "2026-07-01");
  assert.equal(r.tach, 1000);
});

test("toReadings: hours_reading source is mapped, not passed through", () => {
  const out = toReadings(
    [],
    [
      reading({ id: "a", source: "myflightbook" }),
      reading({ id: "b", source: "manual" }),
      reading({ id: "c", source: "adsb_estimate" }),
    ],
  );
  assert.deepEqual(
    out.map((r) => r.source),
    ["mfb", "manual", "adsb"],
  );
});

test("toReadings: only *_estimate rows are flagged estimated", () => {
  // The utilization rate excludes estimates — treating an ADS-B guess as a real
  // meter read would make the rate partly a function of its own output.
  const out = toReadings(
    [],
    [reading({ id: "a", source: "myflightbook" }), reading({ id: "b", source: "adsb_estimate" })],
  );
  assert.equal(out[0].estimated, false);
  assert.equal(out[1].estimated, true);
});

test("toReadings: enrollment is appended as an oldest-origin anchor", () => {
  const out = toReadings([], [], { hobbs: 10, tach: 20, airframe: 30, date: "2020-01-01" });
  const anchor = out.find((r) => r.id === "enrollment");
  assert.ok(anchor);
  assert.equal(anchor.source, "enrollment");
  assert.equal(anchor.tach, 20);
  assert.equal(anchor.date, "2020-01-01");
});

test("toReadings: an all-null enrollment adds nothing", () => {
  assert.equal(toReadings([], [], { hobbs: null, tach: null, airframe: null }).length, 0);
  assert.equal(toReadings([], [], null).length, 0);
  assert.equal(toReadings([], []).length, 0);
});

// --- currentMetersFrom ------------------------------------------------------

test("currentMetersFrom: latest readings become the current meters", () => {
  const m = currentMetersFrom(
    toReadings([entry({ entry_date: "2026-07-01", tach: 1000 })], [reading({ reading_date: "2026-07-10", hobbs: 500 })]),
    [],
  );
  assert.equal(m.tach.tach, 1000);
  assert.equal(m.hobbs.hobbs, 500);
});

test("currentMetersFrom: no readings at all → nulls, not a throw", () => {
  const m = currentMetersFrom([], []);
  assert.equal(m.tach.tach, null);
  assert.equal(m.hobbs.hobbs, null);
  assert.equal(typeof m.baselineFor, "function");
  assert.equal(typeof m.toTotalHours, "function");
});

test("currentMetersFrom: a meter replacement is stitched, so time doesn't run backwards", () => {
  // Tach replaced on 2026-06-01: old meter read 1200, new one started at 0.
  // A later reading of 40 on the new meter is really 1240 total.
  const resets: MeterReset[] = [{ meter: "tach", date: "2026-06-01", prior: 1200, next: 0 }];
  const readings = toReadings(
    [
      entry({ id: "old", entry_date: "2026-05-01", tach: 1200 }),
      entry({ id: "new", entry_date: "2026-07-01", tach: 40 }),
    ],
    [],
  );

  const stitched = currentMetersFrom(readings, resets);
  assert.equal(stitched.tach.tach, 1240, "post-reset reading must be lifted onto the total scale");
  assert.equal(stitched.face.tach, 40, "the app must display and prefill the replacement meter's face reading");

  // Without the reset declared, the same rows read as the meter going backwards.
  assert.equal(currentMetersFrom(readings, []).tach.tach, 40);
  assert.equal(currentMetersFrom(readings, []).face.tach, 40);
});

test("currentMetersFrom: toTotalHours lifts a stored scalar onto the readings' scale", () => {
  const resets: MeterReset[] = [{ meter: "tach", date: "2026-06-01", prior: 1200, next: 0 }];
  const m = currentMetersFrom(toReadings([entry({ entry_date: "2026-07-01", tach: 40 })], []), resets);
  // A last-done of 20 recorded AFTER the swap is 1220 in total time.
  assert.equal(m.toTotalHours(20, "2026-07-01", "tach"), 1220);
  // Identity when there is no reset to apply.
  assert.equal(currentMetersFrom([], []).toTotalHours(20, "2026-07-01", "tach"), 20);
});

// --- The hobbs→tach bridge must come off NORMALIZED readings ----------------
// Reported via a nonsensical oil burn rate (666 hrs/qt). The bridge had been
// built from RAW rows, so a mis-keyed reading with the same number in both
// fields became a "pair" — anchoring the conversion at hobbs==tach and throwing
// the estimate out by thousands of hours. normalizeReadings() exists to discard
// exactly that, and currentMetersFrom() now owns the bridge so no caller can
// skip it.

test("currentMetersFrom: a mis-keyed hobbs==tach row does not anchor the bridge", () => {
  const raw = toReadings(
    [
      entry({ id: "a", entry_date: "2026-03-18", hobbs: 930.0, tach: 4126.5 }),
      entry({ id: "b", entry_date: "2026-07-26", hobbs: 957.6, tach: 4151.4 }),
      // Same value in both fields — a transcription slip, not a real pair.
      entry({ id: "c", entry_date: "2026-08-01", hobbs: 4151.4, tach: 4151.4 }),
    ],
    [],
  );
  const bridge = currentMetersFrom(raw, []).bridge;
  assert.ok(bridge, "there are real pairs, so a bridge should exist");
  assert.notEqual(bridge.anchorHobbs, bridge.anchorTach, "the mis-keyed row must not anchor it");
  assert.equal(bridge.anchorHobbs, 957.6);
  assert.equal(bridge.anchorTach, 4151.4);

  // And the conversion it produces stays in the right neighbourhood: ~6 hobbs
  // hours of flying is ~6 tach hours, not thousands.
  const t = bridge.anchorTach + bridge.ratio * (963.8 - bridge.anchorHobbs);
  assert.ok(t > 4151 && t < 4160, `bridged tach ${t} is not plausible`);
});

test("currentMetersFrom: no co-recorded pair at all → no bridge, rather than a guess", () => {
  const raw = toReadings(
    [entry({ id: "a", entry_date: "2026-07-26", hobbs: 957.6, tach: null })],
    [],
  );
  assert.equal(currentMetersFrom(raw, []).bridge, null);
});
