// Contract tests for the public v1 maintenance status (DAT-01, M3): GET /api/v1/aircraft/{id}/airworthiness keeps
// every field integrators read, adds `nothing_overdue` and `as_of`, and takes every due value from computeStatus.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DueInput } from "../src/lib/due/engine";
import { computeStatus } from "../src/lib/due/engine";
import { apiDueBody, v1StatusItems, v1SummaryOf, URGENCY_OF } from "../src/lib/due/v1";
import { airworthinessBody, airworthyDeprecationHeaders, AIRWORTHY_DEPRECATED_AT } from "../src/lib/oauth/v1Status";
import type { CurrentTach, CurrentHobbs } from "../src/lib/hobbsTach";

const TODAY = "2026-11-18";
const tach = { tach: 4212.4, estimated: false, rough: false, asOf: "2026-11-14" } as CurrentTach;
const hobbs = { hobbs: 4680.4, estimated: false, rough: false, asOf: "2026-11-14" } as CurrentHobbs;

function n734dm(extra: Partial<DueInput> = {}): DueInput {
  return {
    aircraft: { id: "ac-1", tail_number: "N734DM", enrollment_date: "2020-01-01", enrollment_tach: 3900, enrollment_hobbs: null },
    hours_reading: [{ id: "hr-1", reading_date: "2026-11-14", tach: 4212.4, hobbs: 4680.4, source: "manual" }],
    maintenance_item: [
      { id: "mx-annual", kind: "annual", label: "Annual inspection (91.409)", regulatory: true, interval_months: 12, interval_hours: null, last_done_date: "2026-07-14", last_done_hours: 4168.3 },
      { id: "mx-vor", kind: "vor", label: "VOR check", regulatory: true, interval_months: 1, interval_hours: null, last_done_date: "2026-10-12", last_done_hours: null, ifr_only: true },
      { id: "mx-oil", kind: "oil_change", label: "Oil change", regulatory: false, interval_months: null, interval_hours: 50, last_done_date: "2026-09-03", last_done_hours: 4172.1, meter: "tach" },
      { id: "mx-xpdr", kind: "transponder", label: "Transponder", regulatory: true, interval_months: 24, interval_hours: null, last_done_date: "2024-12-03", last_done_hours: null },
    ],
    ad_compliance: [
      { id: "ad-seat", kind: "ad", reference: "2011-10-09", recurring: true, status: "complied", interval_months: null, interval_hours: 100, complied_date: "2026-07-14", complied_hours: 4168.3 },
      { id: "ad-caps", kind: "ad", reference: "76-07-12", recurring: false, status: "complied", interval_months: null, interval_hours: null, complied_date: "1998-04-18", complied_hours: null, next_due_date: "1999-01-01" },
    ],
    document: [{ id: "doc-reg", type: "registration", title: null, expires_on: "2026-01-01", track_expiry: true }],
    ...extra,
  };
}
const body = (input: DueInput) => airworthinessBody({ aircraftId: "ac-1", input, today: TODAY, tach, hobbs });

test("airworthiness: keeps every v1 field and adds nothing_overdue and as_of", () => {
  const b = body(n734dm());
  assert.deepEqual(Object.keys(b), [
    "aircraft_id", "tail_number", "as_of", "current_hours", "current_tach", "current_hobbs", "summary",
    "airworthiness_directives", "inspections",
  ]);
  assert.deepEqual(Object.keys(b.current_tach), ["value", "estimated", "rough", "as_of"]);
  assert.deepEqual(Object.keys(b.summary), ["airworthy", "nothing_overdue", "overdue", "due_soon"]);
  assert.deepEqual(Object.keys(b.airworthiness_directives[0]), [
    "reference", "title", "kind", "status", "recurring", "complied_date", "complied_hours", "next_due_date", "next_due_hours", "urgency",
  ]);
  assert.deepEqual(Object.keys(b.inspections[0]), [
    "kind", "label", "regulatory", "last_done_date", "last_done_hours", "next_due_date", "next_due_hours", "meter", "urgency",
  ]);
  assert.equal(b.as_of, TODAY);
  assert.equal(b.current_hours, b.current_tach.value);
  assert.equal(b.tail_number, "N734DM");
});

test("airworthiness: due values and urgency are the engine's", () => {
  const input = n734dm();
  const b = body(input);
  const snap = computeStatus(input, TODAY);
  const vor = b.inspections.find((i) => i.kind === "vor")!;
  assert.equal(vor.next_due_date, "2026-11-11"); // 30 days, exact (09 §3.2)
  assert.equal(vor.urgency, "overdue");
  const xpdr = b.inspections.find((i) => i.kind === "transponder")!;
  assert.equal(xpdr.next_due_date, "2026-12-31"); // calendar month rule
  assert.equal(xpdr.urgency, "due_soon");
  const oil = b.inspections.find((i) => i.kind === "oil_change")!;
  assert.equal(oil.next_due_hours, 4222.1);
  assert.equal(oil.meter, "tach");
  assert.equal(oil.urgency, "due_soon"); // 9.7 h left
  const seat = b.airworthiness_directives.find((d) => d.reference === "2011-10-09")!;
  assert.equal(seat.next_due_hours, 4268.3);
  assert.equal(seat.urgency, "upcoming");
  for (const i of b.inspections) {
    const item = snap.items.find((x) => x.kind === i.kind && x.source === "maintenance")!;
    assert.equal(i.urgency, URGENCY_OF[item.status], i.kind);
  }
  assert.deepEqual(b.summary, { airworthy: false, nothing_overdue: false, overdue: 1, due_soon: 2 });
});

test("airworthiness: a directive the engine does not track keeps its stored dates and reads none", () => {
  const caps = body(n734dm()).airworthiness_directives.find((d) => d.reference === "76-07-12")!;
  // v1 judged the stored next due and said overdue; a one-time AD complied in 1998 is not a due item (09 §3.2).
  assert.equal(caps.urgency, "none");
  assert.equal(caps.next_due_date, "1999-01-01");
});

test("airworthiness: summary counts cover directives and inspections, not documents", () => {
  const b = body(n734dm());
  assert.equal(computeStatus(n734dm(), TODAY).counts.overdue, 2); // the lapsed registration counts in v2
  assert.equal(b.summary.overdue, 1);
});

test("airworthiness: airworthy keeps its old meaning, the same as nothing_overdue", () => {
  const clear = n734dm({
    maintenance_item: [{ id: "mx-annual", kind: "annual", label: "Annual", regulatory: true, interval_months: 12, interval_hours: null, last_done_date: "2026-07-14", last_done_hours: 4168.3 }],
    ad_compliance: [],
  });
  const b = body(clear);
  assert.equal(b.summary.nothing_overdue, true);
  assert.equal(b.summary.airworthy, b.summary.nothing_overdue);
  assert.equal(body(n734dm()).summary.airworthy, false);
});

test("airworthiness: an unconfirmed AI-read tach never moves urgency (09 §3.1, F-1)", () => {
  // The AI misread 4256 as 9256 on a page nobody confirmed. v1 counted it and flipped hours items to overdue.
  const misread = n734dm({
    logbook: [{ id: "lb-1", type: "engine" }],
    log_entry: [{ id: "e-ai", logbook_id: "lb-1", entry_date: "2026-11-16", tach: 9256, trust: "ai_read" }],
  });
  assert.deepEqual(body(misread).inspections, body(n734dm()).inspections);
  assert.deepEqual(body(misread).summary, body(n734dm()).summary);
});

test("airworthiness: the Deprecation header names a date and links the docs absolutely; no Sunset yet", () => {
  const h = airworthyDeprecationHeaders("https://mytaillog.com/");
  assert.match(h.Deprecation, /^@\d+$/);
  assert.equal(h.Deprecation, `@${AIRWORTHY_DEPRECATED_AT}`);
  assert.equal(new Date(AIRWORTHY_DEPRECATED_AT * 1000).toISOString(), "2026-11-28T00:00:00.000Z");
  assert.match(h.Link, /^<https:\/\/mytaillog\.com\/developers\/docs#airworthiness>; rel="deprecation"/);
  assert.equal("Sunset" in h, false);
  assert.match(airworthyDeprecationHeaders().Link, /^<https?:\/\/[^>]+\/developers\/docs#airworthiness>; rel="deprecation"/);
});

test("v1 screens: adapted items carry the engine's urgency, dates and hours", () => {
  const input = n734dm();
  const snap = computeStatus(input, TODAY);
  const items = v1StatusItems(snap, input);
  assert.deepEqual(items.map((i) => i.id).sort(), ["ad-seat", "mx-annual", "mx-oil", "mx-vor", "mx-xpdr"]);
  const oil = items.find((i) => i.id === "mx-oil")!;
  assert.equal(oil.label, "Oil change");
  assert.equal(oil.nextDueForItem, 4222.1);
  assert.equal(oil.currentForItem, 4212.4);
  assert.equal(oil.lastDoneForItem, 4172.1);
  assert.equal(oil.urgency, "due_soon");
  assert.deepEqual(v1SummaryOf(snap), { overdue: 1, due: 2, current: 2, unknown: 0 });
});

test("apiDueBody: as_of is the engine's today", () => {
  const input = n734dm();
  assert.equal(apiDueBody(computeStatus(input, "2027-01-05"), input).as_of, "2027-01-05");
});

// --- Directives the owner marked Does not apply / Superseded (09 §3.2, owner decision 2026-11-29) --------------------
// A recurring AD the owner marked Does not apply or Superseded is not a due item in the engine, so v2 Status, the
// reminders, the phones, the v1 screens and the API all agree: never due, never overdue, never counted.
const pumpAd = (status: string): DueInput => n734dm({
  ad_compliance: [{
    id: "ad-pump", kind: "ad", reference: "2017-16-11", recurring: true, status, interval_months: 12, interval_hours: null,
    complied_date: "2023-02-01", complied_hours: null, next_due_date: "2025-01-01",
  }],
  maintenance_item: [{ id: "mx-annual", kind: "annual", label: "Annual", regulatory: true, interval_months: 12, interval_hours: null, last_done_date: "2026-07-14", last_done_hours: 4168.3 }],
});
for (const status of ["not_applicable", "superseded"]) {
  test(`due engine: a recurring AD marked ${status} is not a due item and is never overdue`, () => {
    const input = pumpAd(status);
    const snap = computeStatus(input, TODAY);
    assert.equal(snap.items.some((i) => i.key === "ad:ad-pump"), false, "not a due item (09 §3.2)");
    // Years later it is still not due.
    assert.equal(computeStatus(input, "2031-06-01").items.some((i) => i.key === "ad:ad-pump"), false);
    const b = body(input);
    const pump = b.airworthiness_directives.find((d) => d.reference === "2017-16-11")!;
    assert.equal(pump.urgency, "none");
    assert.equal(pump.status, status);
    assert.equal(pump.next_due_date, "2025-01-01"); // the stored value, as an untracked row
    assert.deepEqual(b.summary, { airworthy: true, nothing_overdue: true, overdue: 0, due_soon: 0 });
    assert.equal(v1StatusItems(snap, input).some((i) => i.id === "ad-pump"), false, "the v1 lists leave it out");
    assert.equal(v1SummaryOf(snap).overdue, 0);
  });
}

for (const status of ["open", "complied"]) {
  test(`due engine: a recurring AD with status ${status} is still a due item and goes overdue`, () => {
    const input = pumpAd(status);
    const snap = computeStatus(input, TODAY);
    assert.equal(snap.items.find((i) => i.key === "ad:ad-pump")?.status, "overdue");
    assert.equal(body(input).summary.overdue, 1);
    assert.equal(v1SummaryOf(snap).overdue, 1);
  });
}

// --- Hours on the meter's face after a meter swap (review of DAT-01) ------------------------------------------------
test("airworthiness: next_due_hours is on the face of the meter, so next_due_hours - current_hours is the hours left", () => {
  // The tach was replaced at 3,000 and now reads 1,500; a 100-hour AD was complied with at 1,450 on the new tach.
  const input: DueInput = {
    aircraft: { id: "ac-1", tail_number: "N734DM", enrollment_date: "2020-01-01", enrollment_tach: 2900, enrollment_hobbs: null },
    meter_reset: [{ meter: "tach", reset_date: "2025-01-01", prior_value: 3000, new_value: 0 }],
    hours_reading: [{ id: "hr-1", reading_date: "2026-11-14", tach: 1500, hobbs: null, source: "manual" }],
    maintenance_item: [{ id: "mx-oil", kind: "oil_change", label: "Oil change", regulatory: false, interval_months: null, interval_hours: 50, last_done_date: "2026-10-01", last_done_hours: 1480, meter: "tach" }],
    ad_compliance: [{ id: "ad-seat", kind: "ad", reference: "2011-10-09", recurring: true, status: "complied", interval_months: null, interval_hours: 100, complied_date: "2026-10-01", complied_hours: 1450 }],
  };
  const face = { tach: 1500, estimated: false, rough: false, asOf: "2026-11-14" } as CurrentTach;
  const b = airworthinessBody({ aircraftId: "ac-1", input, today: TODAY, tach: face, hobbs });
  const snap = computeStatus(input, TODAY);
  const remaining = (key: string) => snap.items.find((i) => i.key === key)!.hours!.remaining;
  const seat = b.airworthiness_directives[0];
  assert.equal(b.current_hours, 1500);
  assert.equal(seat.complied_hours, 1450);
  assert.equal(seat.next_due_hours, 1550); // the stitched limit is 4,550
  assert.equal(Math.round((seat.next_due_hours! - b.current_hours!) * 10) / 10, remaining("ad:ad-seat"));
  const oil = b.inspections[0];
  assert.equal(oil.next_due_hours, 1530);
  assert.equal(Math.round((oil.next_due_hours! - b.current_hours!) * 10) / 10, remaining("mx:mx-oil"));
  // The v1 screens count on the stitched scale, current and limit alike (as lib/status.ts did via toTotalHours).
  const v = v1StatusItems(snap, input).find((i) => i.id === "ad-seat")!;
  assert.equal(v.nextDueForItem, 4550);
  assert.equal(v.currentForItem, 4500);
});
