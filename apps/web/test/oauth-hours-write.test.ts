import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/lib/oauth/resource";
import { callerRef, toApiRow } from "../src/lib/oauth/hoursWrite";

// POST /api/v1/aircraft/{id}/hours: a third-party reading belongs to the client
// that sent it, its conflict key is scoped to that client, and it can't be dated
// in the future (migration 0123).

const now = new Date("2026-11-28T12:00:00Z");
const ctx = { aircraftId: "ac", accountId: "acct", clientId: "client-a", now };

const badRequest = (fn: () => unknown) =>
  assert.throws(fn, (e: unknown) => e instanceof ApiError && e.status === 400 && e.code === "invalid_request");

test("a third-party reading is stored as source api with its client id, never as myflightbook", () => {
  const row = toApiRow({ hobbs: 947.66, reading_date: "2026-07-14", external_ref: "123456" }, ctx);
  assert.equal(row.source, "api");
  assert.equal(row.oauth_client_id, "client-a");
  assert.equal(row.hobbs, 947.7);
  assert.equal(row.reading_date, "2026-07-14");
  assert.equal(row.synced_by, "acct");
});

test("the conflict key is scoped per client: a MyFlightBook flight id can't collide with a synced row", () => {
  // MyFlightBook sync stores (aircraft, 'myflightbook', '123456'). The API row
  // differs in source AND carries the client prefix, so the unique key
  // (aircraft_id, source, external_ref) can never match the synced row.
  const a = toApiRow({ tach: 4141.6, reading_date: "2026-07-14", external_ref: "123456" }, ctx);
  const b = toApiRow({ tach: 4141.6, reading_date: "2026-07-14", external_ref: "123456" }, { ...ctx, clientId: "client-b" });
  assert.notEqual(a.source, "myflightbook");
  assert.equal(a.external_ref, "client-a:123456");
  assert.equal(b.external_ref, "client-b:123456");
  assert.notEqual(a.external_ref, b.external_ref);
  assert.equal(callerRef("client-a", a.external_ref), "123456");
  // The deterministic default ref is namespaced too.
  assert.equal(toApiRow({ hobbs: 10, reading_date: "2026-07-14" }, ctx).external_ref, "client-a:2026-07-14:10:");
});

test("a future reading_date is a 400; today and tomorrow (time zones ahead of UTC) are accepted", () => {
  badRequest(() => toApiRow({ hobbs: 10, reading_date: "2026-11-30" }, ctx));
  badRequest(() => toApiRow({ hobbs: 10, reading_date: "2031-01-01" }, ctx));
  assert.equal(toApiRow({ hobbs: 10, reading_date: "2026-11-29" }, ctx).reading_date, "2026-11-29");
  assert.equal(toApiRow({ hobbs: 10, reading_date: "2026-11-28T23:00:00Z" }, ctx).reading_date, "2026-11-28");
  assert.equal(toApiRow({ hobbs: 10 }, ctx).reading_date, "2026-11-28");
});

test("an unreadable reading_date is a 400 instead of silently becoming today", () => {
  badRequest(() => toApiRow({ hobbs: 10, reading_date: "2026-13-45" }, ctx));
  badRequest(() => toApiRow({ hobbs: 10, reading_date: "yesterday" }, ctx));
  badRequest(() => toApiRow({ hobbs: 10, reading_date: 20260714 }, ctx));
});

test("meter validation is unchanged", () => {
  badRequest(() => toApiRow({}, ctx));
  badRequest(() => toApiRow({ hobbs: -5 }, ctx));
  badRequest(() => toApiRow(null, ctx));
});
