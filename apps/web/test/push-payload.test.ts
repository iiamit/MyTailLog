// NAT-12 / NAT-13 / NAT-20: what each push carries. Every push names its kind and Android channel in its data; Android
// gets data-only messages (so the app draws actions and per-kind channels in the background); iOS gets the category
// that matches the actions it registers; reading progress is Android-only and deduped per batch.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  apnsBody, apnsHeaders, CHANNELS, fcmMessage, fleetPush, MAX_PUSH_ITEMS, PUSH_BUDGET_BYTES, pushBytes, pushData, readingDonePush, readingProgressPush,
  reminderPush, sendsToIos, type PushMessage,
} from "../src/lib/pushPayload";
import { composeAircraft, composePush } from "../src/lib/notifications";
import type { DueItem } from "../src/lib/due/engine";

const items = (n: number, prefix = "mx") => Array.from({ length: n }, (_, i) => ({ itemKey: `${prefix}:${i}`, dueSignature: `sig${i}` }));
const base = { aircraftId: "ac1", title: "N734DM: Annual due Dec 31", body: "43 days left.", deepLink: "mytaillog://aircraft/ac1/status/item/mx:0" };

test("every kind names its Android channel, and kind and channel_id always win over caller data", () => {
  assert.deepEqual(CHANNELS, { due: "due", visit: "due", test: "due", reading_done: "pages", reading_progress: "reading", sync: "sync" });
  const d = pushData({ kind: "reading_done", title: "t", body: "b", data: { kind: "spoofed", channel_id: "due", batchId: "b1" } });
  assert.equal(d.kind, "reading_done");
  assert.equal(d.channel_id, "pages");
  assert.equal(d.batchId, "b1");
});

test("a single completable item gets DUE (Mark done, Remind me in a week, Open the page) with its items for the snooze", () => {
  const p = reminderPush({ ...base, kind: "lead", items: items(1) });
  assert.equal(p.kind, "due");
  assert.equal(p.category, "DUE");
  assert.deepEqual(JSON.parse(p.data!.items), [{ itemKey: "mx:0", dueSignature: "sig0" }]);
  assert.equal(p.data!.aircraftId, "ac1");
  assert.equal(p.data!.deepLink, base.deepLink);
});

test("several items, or one that can't be completed from a phone, get DUE_MANY (no Mark done)", () => {
  assert.equal(reminderPush({ ...base, kind: "lead", items: items(3) }).category, "DUE_MANY");
  assert.equal(reminderPush({ ...base, kind: "lead", items: items(1, "doc") }).category, "DUE_MANY");
  assert.equal(reminderPush({ ...base, kind: "lead", items: [] }).category, undefined);
});

test("visit reminders get VISIT and carry the visit id; the item list is capped for the 4 KB payload", () => {
  const v = reminderPush({ ...base, kind: "visit_risk", items: items(30), visitId: "v1" });
  assert.equal(v.kind, "visit");
  assert.equal(v.category, "VISIT");
  assert.equal(v.data!.visitId, "v1");
  assert.equal(JSON.parse(v.data!.items).length, MAX_PUSH_ITEMS);
  assert.ok(Buffer.byteLength(JSON.stringify(apnsBody(v))) < 4096);
  assert.ok(Buffer.byteLength(JSON.stringify(fcmMessage("t", v))) < 4096);
});

test("long item keys: items are dropped until both services' payloads fit, instead of the push being refused", () => {
  // The write path allows item keys up to about 200 characters and due signatures up to 100.
  const long = Array.from({ length: 12 }, (_, i) => ({ itemKey: `mx:${String(i).padStart(3, "0")}${"k".repeat(196)}`, dueSignature: "s".repeat(100) }));
  const title = "N734DM: ".concat("T".repeat(120));
  const body = "B".repeat(240);
  for (const kind of ["lead", "visit"]) {
    const p = reminderPush({ ...base, title, body, kind, items: long, visitId: kind === "visit" ? "v1" : null });
    const kept = JSON.parse(p.data!.items) as { itemKey: string }[];
    assert.ok(kept.length > 0 && kept.length < long.length, `kept ${kept.length}`);
    assert.deepEqual(kept.map((k) => k.itemKey), long.slice(0, kept.length).map((k) => k.itemKey), "the first items are kept, in order");
    assert.ok(pushBytes(p) <= PUSH_BUDGET_BYTES);
    assert.ok(Buffer.byteLength(JSON.stringify(apnsBody(p))) < 4096);
    assert.ok(Buffer.byteLength(JSON.stringify(fcmMessage("t", p).data)) < 4096);
  }
  // A short list is left whole.
  assert.equal(JSON.parse(reminderPush({ ...base, kind: "lead", items: items(12) }).data!.items).length, 12);
});

test("FCM: data only (no notification block), so the app draws the channel and actions even in the background", () => {
  const m = fcmMessage("tok", reminderPush({ ...base, kind: "lead", items: items(1) }));
  assert.equal(m.token, "tok");
  assert.equal("notification" in m, false);
  assert.equal("notification" in m.android, false);
  assert.equal(m.data.kind, "due");
  assert.equal(m.data.channel_id, "due");
  assert.equal(m.data.title, base.title);
  assert.equal(m.data.body, base.body);
  assert.equal(m.data.category, "DUE", "Android offers the category's actions from the data");
  assert.equal(m.android.priority, "HIGH");
  for (const v of Object.values(m.data)) assert.equal(typeof v, "string", "FCM data values must be strings");
});

test("FCM reading progress: low priority, short TTL, collapsed per batch; no alert words", () => {
  const p = readingProgressPush({ batchId: "b1", aircraftId: "ac1", read: 2, total: 6, active: 4, waiting: 0 });
  const m = fcmMessage("tok", p);
  assert.equal(m.data.kind, "reading_progress");
  assert.equal(m.data.channel_id, "reading");
  assert.deepEqual([m.data.read, m.data.total, m.data.active, m.data.waiting, m.data.batchId], ["2", "6", "4", "0", "b1"]);
  assert.equal("title" in m.data, false);
  assert.equal(m.android.priority, "NORMAL");
  assert.equal(m.android.ttl, "600s");
  assert.equal((m.android as { collapse_key?: string }).collapse_key, "reading-b1");
});

test("reading progress never goes to iOS; everything else does", () => {
  assert.equal(sendsToIos("reading_progress"), false);
  for (const k of ["due", "visit", "reading_done", "sync", "test"] as const) assert.equal(sendsToIos(k), true);
});

test("APNs alert: category, aircraft thread, content-available for the pull, data at the top level", () => {
  const b = apnsBody(reminderPush({ ...base, kind: "lead", items: items(1) })) as { aps: Record<string, unknown>; [k: string]: unknown };
  assert.deepEqual(b.aps.alert, { title: base.title, body: base.body });
  assert.equal(b.aps.category, "DUE");
  assert.equal(b.aps["thread-id"], "aircraft-ac1");
  assert.equal(b.aps["content-available"], 1);
  assert.equal(b.kind, "due");
  assert.equal(b.channel_id, "due");
  assert.equal(b.deepLink, base.deepLink);
  const h = apnsHeaders(reminderPush({ ...base, kind: "lead", items: items(1) }), 1_000_000);
  assert.equal(h["apns-push-type"], "alert");
  assert.equal(h["apns-priority"], "10");
  assert.equal(h["apns-expiration"], String(1000 + 12 * 3600));
});

test("APNs silent sync: background push type, priority 5, no alert", () => {
  const sync: PushMessage = { kind: "sync", title: "", body: "" };
  const b = apnsBody(sync) as { aps: Record<string, unknown> };
  assert.deepEqual(b.aps, { "content-available": 1 });
  const h = apnsHeaders(sync);
  assert.equal(h["apns-push-type"], "background");
  assert.equal(h["apns-priority"], "5");
});

test("pages read (M-SCAN-04): PAGES_READ category, the batch for dedupe, and how many need a look", () => {
  const p = readingDonePush({ title: "6 pages are read. 2 need a look.", body: "b", deepLink: "mytaillog://aircraft/ac1/review", batchId: "b1", aircraftId: "ac1", needsLook: 2 });
  assert.equal(p.category, "PAGES_READ");
  const d = fcmMessage("t", p).data;
  assert.deepEqual([d.kind, d.channel_id, d.batchId, d.needsLook], ["reading_done", "pages", "b1", "2"]);
  assert.equal(apnsHeaders(p)["apns-collapse-id"], "reading-b1");
  assert.equal(readingDonePush({ ...p.data!, title: "t", body: "b", deepLink: "x", batchId: "b2", aircraftId: null, needsLook: -3 }).data!.needsLook, "0");
});

test("a fleet push has no actions (a snooze needs one aircraft)", () => {
  const f = fleetPush("Reminders for 2 aircraft", "x · y", "mytaillog://aircraft/a/status");
  assert.equal(f.category, undefined);
  assert.equal(f.data!.items, undefined);
});

const due = (o: Partial<DueItem> = {}): DueItem => ({
  key: "mx:xpdr", source: "maintenance", kind: "transponder", label: "Transponder check", rule: "", line: null,
  regulatory: true, advisory: false, ifrOnly: false, status: "current",
  calendar: { dueDate: "2027-01-31", daysLeft: 0, calendarMonthRule: true }, hours: null, first: "calendar", firstDate: "2027-01-31",
  lastDone: null, waitingEntryId: null, providerId: null, visitId: null, reminder: { nextAt: null, kind: null, snoozedUntil: null }, ...o,
});

test("the daily push: one aircraft carries its items and category; several aircraft are summed up without actions", () => {
  const one = composeAircraft({ id: "ac", tail: "N734DM" }, [{
    itemKey: "mx:x", dueSignature: "s", kind: "lapse", nth: 1,
    item: due({ status: "overdue", calendar: { dueDate: "2026-10-31", daysLeft: -18, calendarMonthRule: true } }),
  }], "2026-11-18");
  const p = composePush([one])!;
  assert.equal(p.kind, "due");
  assert.equal(p.category, "DUE");
  assert.equal(p.data!.aircraftId, "ac");
  assert.deepEqual(JSON.parse(p.data!.items), [{ itemKey: "mx:x", dueSignature: "s" }]);
  const fleet = composePush([one, { ...one, aircraftId: "ac2", title: "N2: x" }])!;
  assert.equal(fleet.title, "Reminders for 2 aircraft");
  assert.equal(fleet.category, undefined);
});
