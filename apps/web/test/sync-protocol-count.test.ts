import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { noteSyncProtocol, v2Share } from "../src/lib/syncProtocolCount";
import { SyncProtocols } from "../src/app/(v1)/admin/SyncProtocols";

// REL-06: first-party distinct users per day on sync v1 vs v2 (0215) for the dated Capacitor sunset. Both pull routes
// count the caller, counting never fails a pull, and the admin page shows both counts.

type Call = { fn: string; args: { p_protocol: string } };
const fakeDb = (result: () => Promise<{ error: { message: string } | null }>) => {
  const calls: Call[] = [];
  return { calls, rpc: (fn: "note_sync_protocol", args: { p_protocol: "v1" | "v2" }) => (calls.push({ fn, args }), result()) };
};

test("each user is counted once per protocol and day by this server", async () => {
  const db = fakeDb(async () => ({ error: null }));
  const day = new Date("2026-11-29T10:00:00Z");
  await noteSyncProtocol(db, "user-a", "v2", day);
  await noteSyncProtocol(db, "user-a", "v2", day); // the next page of the same first sync
  await noteSyncProtocol(db, "user-a", "v1", day); // the same owner on the old app too
  await noteSyncProtocol(db, "user-b", "v2", day);
  assert.deepEqual(db.calls.map((c) => c.args.p_protocol), ["v2", "v1", "v2"]);
  await noteSyncProtocol(db, "user-a", "v2", new Date("2026-11-30T00:00:01Z"));
  assert.equal(db.calls.length, 4, "a new UTC day counts again");
  assert.ok(db.calls.every((c) => c.fn === "note_sync_protocol"));
});

test("a failed count never throws and is retried on the next pull", async () => {
  const day = new Date("2026-12-01T10:00:00Z");
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => void errors.push(a);
  try {
    const failing = fakeDb(async () => ({ error: { message: "function note_sync_protocol does not exist" } }));
    await noteSyncProtocol(failing, "user-c", "v1", day);
    const throwing = fakeDb(async () => { throw new Error("network"); });
    await noteSyncProtocol(throwing, "user-c", "v1", day);
    const ok = fakeDb(async () => ({ error: null }));
    await noteSyncProtocol(ok, "user-c", "v1", day);
    assert.equal(ok.calls.length, 1, "not remembered as counted after a failure");
    assert.equal(errors.length, 2);
  } finally {
    console.error = original;
  }
});

test("both pull routes count their protocol alongside the pull", () => {
  const v1 = readFileSync(new URL("../src/app/api/sync/pull/route.ts", import.meta.url), "utf8");
  const v2 = readFileSync(new URL("../src/app/api/sync/v2/pull/route.ts", import.meta.url), "utf8");
  assert.match(v1, /noteSyncProtocol\(supabase, user\.id, "v1"\)/);
  assert.match(v2, /noteSyncProtocol\(supabase, user\.id, "v2"\)/);
  for (const src of [v1, v2]) assert.match(src, /Promise\.all\(\[/, "counting runs beside the pull, after the sign-in check");
});

test("the admin page shows v1 and v2 users per day", () => {
  const html = renderToStaticMarkup(createElement(SyncProtocols, {
    days: [{ day: "2026-11-29", v1_users: 30, v2_users: 10 }, { day: "2026-11-28", v1_users: 0, v2_users: 0 }],
  }));
  for (const cell of ["Day (UTC)", "v1 users", "v2 users", "2026-11-29", ">30<", ">10<", "25%", "–"]) assert.ok(html.includes(cell), cell);
  assert.match(html, /no device identifiers/);
  assert.match(renderToStaticMarkup(createElement(SyncProtocols, { days: [] })), /No phone has synced/);
  const page = readFileSync(new URL("../src/app/(v1)/admin/page.tsx", import.meta.url), "utf8");
  assert.match(page, /from\("admin_sync_protocol_daily"\)/);
  assert.match(page, /<SyncProtocols days=\{syncDays\} \/>/);
});

test("v2 share is a whole percentage of the day's syncing users", () => {
  assert.equal(v2Share({ day: "d", v1_users: 1, v2_users: 2 }), "67%");
  assert.equal(v2Share({ day: "d", v1_users: 0, v2_users: 0 }), "–");
});

test("the migration keeps account ids only, cascades with the account and hides rows from users", () => {
  const sql = readFileSync(new URL("../../../supabase/migrations/0215_sync_protocol_users.sql", import.meta.url), "utf8");
  assert.match(sql, /references auth\.users \(id\) on delete cascade/);
  assert.match(sql, /revoke all on sync_protocol_user_day from anon, authenticated/);
  assert.match(sql, /revoke all on admin_sync_protocol_daily from anon, authenticated/);
  assert.doesNotMatch(sql.replace(/--.*$/gm, ""), /device|user_agent|ip_address|install_id/i, "no device identifiers in the schema");
});
