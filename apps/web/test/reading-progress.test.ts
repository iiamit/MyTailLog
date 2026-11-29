// NAT-13: the server half of Android's reading progress. After each reading round the uploader's current Android
// phones get one data push per open batch; a finished batch, or an owner with only legacy Android or iOS phones,
// gets nothing; dead tokens are removed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sendReadingProgress } from "../src/lib/extraction/readingProgress";
import type { PushMessage } from "../src/lib/pushPayload";

type Row = Record<string, unknown>;
type Tables = { scan_batch: Row[]; page: Row[]; device_token: Row[] };

/** A service client stand-in: eq filters, maybeSingle, and delete().in() recorded. */
function stub(tables: Tables) {
  const deleted: string[] = [];
  const from = (table: keyof Tables) => {
    const filters: [string, unknown][] = [];
    let del = false;
    const rows = () => tables[table].filter((r) => filters.every(([k, v]) => r[k] === v));
    const q = {
      select: () => q,
      delete: () => { del = true; return q; },
      eq: (k: string, v: unknown) => { filters.push([k, v]); return q; },
      in: async (k: string, vs: string[]) => {
        if (del && k === "token") deleted.push(...vs);
        return { data: null, error: null };
      },
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (resolve: (v: { data: Row[]; error: null }) => unknown) => resolve({ data: rows(), error: null }),
    };
    return q;
  };
  return { svc: { from } as never, deleted };
}

const batch = (o: Row = {}) => ({ id: "b1", aircraft_id: "ac1", created_by: "u1", expected_pages: 6, completed_at: null, ...o });
const pages: Row[] = [
  { batch_id: "b1", extraction_status: "extracted", needs_look: false, duplicate_of_page_id: null },
  { batch_id: "b1", extraction_status: "extracted", needs_look: true, duplicate_of_page_id: null },
  { batch_id: "b1", extraction_status: "processing", needs_look: null, duplicate_of_page_id: null },
  { batch_id: "b1", extraction_status: "queued", needs_look: null, duplicate_of_page_id: null },
  { batch_id: "b1", extraction_status: "waiting_allowance", needs_look: null, duplicate_of_page_id: null },
];
const current = { user_id: "u1", platform: "android", token: "fcm-new", app_version: "2.0.0" };
const legacy = { user_id: "u1", platform: "android", token: "fcm-old", app_version: null };
const iphone = { user_id: "u1", platform: "ios", token: "apns", app_version: "2.0.0" };

function recorder(result = { sent: 1, dead: [] as string[] }) {
  const calls: { tokens: string[]; msg: PushMessage }[] = [];
  const send = async (devices: { token: string }[], msg: PushMessage) => { calls.push({ tokens: devices.map((d) => d.token), msg }); return result; };
  return { calls, send };
}

test("an open batch sends one reading_progress push to the uploader's current Android phones only", async () => {
  const { svc } = stub({ scan_batch: [batch()], page: pages, device_token: [current, legacy, iphone, { ...current, user_id: "u2", token: "someone-else" }] });
  const r = recorder();
  assert.equal(await sendReadingProgress(svc, "b1", r.send), true);
  assert.equal(r.calls.length, 1);
  assert.deepEqual(r.calls[0].tokens, ["fcm-new"]);
  assert.equal(r.calls[0].msg.kind, "reading_progress");
  assert.deepEqual(r.calls[0].msg.data, { batchId: "b1", aircraftId: "ac1", read: "2", total: "6", active: "2", waiting: "1" });
});

test("a finished batch sends nothing: its pages-read push replaces the note", async () => {
  const { svc } = stub({ scan_batch: [batch({ completed_at: "2026-11-29T10:00:00Z" })], page: pages, device_token: [current] });
  const r = recorder();
  assert.equal(await sendReadingProgress(svc, "b1", r.send), false);
  assert.equal(r.calls.length, 0);
});

test("an owner with only legacy Android or iOS phones gets no progress push", async () => {
  const { svc } = stub({ scan_batch: [batch()], page: pages, device_token: [legacy, iphone] });
  const r = recorder();
  assert.equal(await sendReadingProgress(svc, "b1", r.send), false);
  assert.equal(r.calls.length, 0);
});

test("an unknown batch or one with no uploader sends nothing", async () => {
  const r = recorder();
  assert.equal(await sendReadingProgress(stub({ scan_batch: [], page: [], device_token: [current] }).svc, "b1", r.send), false);
  assert.equal(await sendReadingProgress(stub({ scan_batch: [batch({ created_by: null })], page: pages, device_token: [current] }).svc, "b1", r.send), false);
  assert.equal(r.calls.length, 0);
});

test("tokens the service reports dead are removed", async () => {
  const { svc, deleted } = stub({ scan_batch: [batch()], page: pages, device_token: [current] });
  const r = recorder({ sent: 0, dead: ["fcm-new"] });
  assert.equal(await sendReadingProgress(svc, "b1", r.send), false);
  assert.deepEqual(deleted, ["fcm-new"]);
});
