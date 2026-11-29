import { test } from "node:test";
import assert from "node:assert/strict";
import { enroll, remindersOnAtFirstEnrollment } from "../src/lib/writes/aircraft";
import type { Db } from "../src/lib/writes/entries";

// GRO-08: profile.preferences starts as {} and the reminder cron only sends when notify_due === true, so the
// first enrollment switches reminders on (07-flows F01 step 8), and never overrides an owner's own choice.

type Op = [string, unknown[]];
const USER = "u-1";
const AIRCRAFT = "a-1";

function fakeDb(o: { otherAircraft: number; prefs: Record<string, unknown> | null; countError?: boolean }) {
  const updates: unknown[] = [];
  const resolve = (table: string, ops: Op[]) => {
    const has = (name: string) => ops.some(([n]) => n === name);
    if (table === "aircraft" && has("insert")) return { error: null };
    if (table === "aircraft" && has("maybeSingle")) return { data: { id: AIRCRAFT, owner_id: USER }, error: null };
    if (table === "aircraft") return o.countError ? { count: null, error: { message: "down" } } : { count: o.otherAircraft, error: null };
    if (table === "logbook") return { error: null };
    if (table === "profile" && has("update")) {
      updates.push((ops.find(([n]) => n === "update")![1][0] as { preferences: unknown }).preferences);
      return { error: null };
    }
    if (table === "profile") return { data: o.prefs === null ? null : { preferences: o.prefs }, error: null };
    throw new Error(`unexpected table ${table}`);
  };
  const from = (table: string) => {
    const ops: Op[] = [];
    const chain: Record<string, unknown> = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === "then") {
          const r = resolve(table, ops);
          return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(r).then(ok, bad);
        }
        return (...args: unknown[]) => {
          ops.push([prop, args]);
          return prop === "maybeSingle" || prop === "single" ? Promise.resolve(resolve(table, ops)) : chain;
        };
      },
    });
    return chain;
  };
  // The Part 91 seed's RPCs are not under test; refusing them exercises the non-fatal path.
  const rpc = async () => ({ data: null, error: { message: "no rpc in this fake" } });
  return { db: { from, rpc } as unknown as Db, updates };
}

test("the first enrollment switches reminders on", async () => {
  const { db, updates } = fakeDb({ otherAircraft: 0, prefs: {} });
  assert.equal(await remindersOnAtFirstEnrollment(db, USER, AIRCRAFT), true);
  assert.deepEqual(updates, [{ notify_due: true }]);
});

test("switching on keeps the other stored preferences", async () => {
  const { db, updates } = fakeDb({ otherAircraft: 0, prefs: { alerts: { annual: { enabled: true, lead_days: 45 } }, ui_design: "v2" } });
  await remindersOnAtFirstEnrollment(db, USER, AIRCRAFT);
  assert.deepEqual(updates, [{ alerts: { annual: { enabled: true, lead_days: 45 } }, ui_design: "v2", notify_due: true }]);
});

test("an owner's own choice is never overridden", async () => {
  for (const notify_due of [false, true]) {
    const { db, updates } = fakeDb({ otherAircraft: 0, prefs: { notify_due } });
    assert.equal(await remindersOnAtFirstEnrollment(db, USER, AIRCRAFT), false);
    assert.deepEqual(updates, []);
  }
});

test("later enrollments and existing owners are left alone", async () => {
  const { db, updates } = fakeDb({ otherAircraft: 2, prefs: {} });
  assert.equal(await remindersOnAtFirstEnrollment(db, USER, AIRCRAFT), false);
  assert.deepEqual(updates, []);
  const failed = fakeDb({ otherAircraft: 0, prefs: {}, countError: true });
  assert.equal(await remindersOnAtFirstEnrollment(failed.db, USER, AIRCRAFT), false, "an unreadable count changes nothing");
  assert.deepEqual(failed.updates, []);
});

test("enroll applies the default as part of the one enrollment write", async () => {
  const { db, updates } = fakeDb({ otherAircraft: 0, prefs: {} });
  const prevError = console.error;
  console.error = () => {};
  try {
    const r = await enroll(db, { aircraftId: AIRCRAFT, userId: USER }, { tail_number: "N12345" });
    assert.equal(r.status, "ok");
  } finally {
    console.error = prevError;
  }
  assert.deepEqual(updates, [{ notify_due: true }]);
});
