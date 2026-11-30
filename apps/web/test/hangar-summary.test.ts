// Owner decision 8 (06 M-HANGAR-01): GET /api/hangar/summary gives the phones' Hangar each visible aircraft's Verdict,
// worst status and oldest overdue item, from the same computeStatus path as Status, under the caller's own access.
import "./helpers/route-harness";
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { FakeSupabase, type FakeUser } from "./helpers/fake-supabase";
import { setCookies } from "./helpers/route-harness";
import { GET } from "../src/app/api/hangar/summary/route";
import { computeStatus } from "../src/lib/due/engine";
import { hangarLevel, hangarSummaryRow, LEVEL_RANK } from "../src/lib/due/hangarSummary";
import { todayIn, type MapInput } from "../src/lib/mapModel";

const OWNER: FakeUser = { id: "00000000-0000-4000-8000-0000000000d1", email: "hangar@example.test", token: "tok-hangar-owner" };
const OUTSIDER: FakeUser = { id: "00000000-0000-4000-8000-0000000000d2", email: "stranger@example.test", token: "tok-hangar-out" };
const OVERDUE = "d1000000-0000-4000-8000-000000000001";
const CURRENT = "d1000000-0000-4000-8000-000000000002";
const NEW = "d1000000-0000-4000-8000-000000000003";
const today = todayIn("UTC");
const yearsAgo = (n: number) => `${Number(today.slice(0, 4)) - n}${today.slice(4, 7)}-01`;

const aircraft = (id: string, tail: string) => ({ id, owner_id: OWNER.id, tail_number: tail, enrollment_date: yearsAgo(3), enrollment_tach: 1000 });
const item = (id: string, aircraftId: string, kind: string, label: string, last: string) => ({
  id, aircraft_id: aircraftId, kind, label, regulatory: true, interval_months: kind === "transponder" ? 24 : 12, interval_hours: null,
  last_done_date: last, last_done_hours: null,
});

let db: FakeSupabase;
beforeEach(() => {
  db = new FakeSupabase();
  db.users = [OWNER, OUTSIDER];
  db.insert("aircraft", aircraft(OVERDUE, "N200OD"), aircraft(CURRENT, "N100OK"),
    { id: NEW, owner_id: OWNER.id, tail_number: "N050NW" });
  db.insert("maintenance_item",
    item("i1", OVERDUE, "annual", "Annual inspection", yearsAgo(2)),
    item("i2", OVERDUE, "transponder", "Transponder check", yearsAgo(4)),
    item("i3", CURRENT, "annual", "Annual inspection", today));
  db.install();
  setCookies([]);
});
afterEach(() => db.uninstall());

const call = (user?: FakeUser) =>
  GET(new Request("http://localhost:3000/api/hangar/summary", { headers: user ? { authorization: `Bearer ${user.token}` } : {} }));

test("anonymous callers are refused", async () => {
  assert.equal((await call()).status, 401);
});

test("every visible aircraft comes back with its worst status, Verdict and oldest overdue item", async () => {
  const res = await call(OWNER);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  const body = await res.json();
  assert.ok(Date.parse(body.asOf) > 0, "asOf is the time the summary was computed");
  assert.equal(body.truncated, false);
  const byId = Object.fromEntries(body.aircraft.map((r: { id: string }) => [r.id, r]));
  assert.deepEqual(Object.keys(byId).sort(), [OVERDUE, CURRENT, NEW].sort());
  assert.equal(byId[OVERDUE].level, "overdue");
  assert.equal(byId[OVERDUE].counts.overdue, 2);
  assert.equal(byId[OVERDUE].oldestOverdue, "Transponder check", "the lapse that is oldest, not the first listed");
  assert.match(byId[OVERDUE].verdict, /2 items are overdue/);
  assert.equal(byId[CURRENT].level, "ok");
  assert.equal(byId[CURRENT].oldestOverdue, null);
  assert.equal(byId[NEW].level, "unknown", "an aircraft still in setup has no status to claim");
});

test("a stranger's aircraft never appears", async () => {
  const body = await (await call(OUTSIDER)).json();
  assert.deepEqual(body.aircraft, []);
});

test("a viewer share appears and drops out once revoked: access is re-read on every call", async () => {
  db.insert("aircraft_share", { id: "s1", aircraft_id: CURRENT, invited_email: OUTSIDER.email, user_id: OUTSIDER.id, role: "viewer", accepted_at: new Date().toISOString() });
  const shared = await (await call(OUTSIDER)).json();
  assert.deepEqual(shared.aircraft.map((r: { id: string }) => r.id), [CURRENT]);
  db.tables.aircraft_share = [];
  const revoked = await (await call(OUTSIDER)).json();
  assert.deepEqual(revoked.aircraft, []);
});

test("the row is computed from the same snapshot Status shows", () => {
  const input = {
    aircraft: aircraft(OVERDUE, "N200OD"),
    maintenance_item: [item("i1", OVERDUE, "annual", "Annual inspection", yearsAgo(2))],
  } as unknown as MapInput;
  const snap = computeStatus(input, today);
  const row = hangarSummaryRow(OVERDUE, snap);
  assert.equal(row.verdict, snap.verdict.text);
  assert.equal(row.level, hangarLevel(snap));
  assert.equal(row.level, "overdue");
  assert.equal(row.oldestOverdue, snap.items.find((i) => i.status === "overdue")?.label);
  assert.ok(row.oldestOverdue);
});

test("a status that could not be computed is unknown, never ok", () => {
  assert.deepEqual(hangarSummaryRow("x", null), { id: "x", level: "unknown", verdict: null, oldestOverdue: null, counts: null });
});

test("levels sort overdue, due soon, ok, unknown", () => {
  const order = (["unknown", "ok", "overdue", "due_soon"] as const).slice().sort((a, b) => LEVEL_RANK[a] - LEVEL_RANK[b]);
  assert.deepEqual(order, ["overdue", "due_soon", "ok", "unknown"]);
});
