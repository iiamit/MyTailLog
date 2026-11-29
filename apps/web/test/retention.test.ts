import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runRetention } from "../src/lib/retention";

type Svc = Parameters<typeof runRetention>[0];

test("retention is one prune_retention call with the database's own defaults (DAT-05)", async () => {
  const calls: { name: string; args: unknown }[] = [];
  const svc = {
    rpc: async (name: string, args: unknown) => (calls.push({ name, args }), { data: { changeLog: 3, receipts: 1, views: 2, minSeqRetained: 41 }, error: null }),
  } as unknown as Svc;
  assert.deepEqual(await runRetention(svc), { changeLog: 3, receipts: 1, views: 2, minSeqRetained: 41 });
  assert.deepEqual(calls, [{ name: "prune_retention", args: {} }]);
});

test("a failed retention pass is logged and never throws into the daily job", async () => {
  const svc = { rpc: async () => ({ data: null, error: { message: "function missing" } }) } as unknown as Svc;
  const logged: string[] = [];
  const original = console.error;
  console.error = (m: string) => logged.push(m);
  try {
    assert.equal(await runRetention(svc), null);
  } finally {
    console.error = original;
  }
  assert.match(logged.join("\n"), /retention failed: function missing/);
});

test("before 0131 is applied, the missing function falls back to the two-year view trim", async () => {
  const deletes: { table: string; before: string }[] = [];
  const svc = {
    rpc: async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function public.prune_retention" } }),
    from: (table: string) => ({
      delete: () => ({ lt: async (_col: string, before: string) => (deletes.push({ table, before }), { count: table === "record_room_view" ? 4 : 1, error: null }) }),
    }),
  } as unknown as Svc;
  const original = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await runRetention(svc, new Date("2026-11-28T00:00:00Z")), { changeLog: 0, receipts: 0, views: 5, minSeqRetained: null });
  } finally {
    console.error = original;
  }
  assert.deepEqual(deletes, [
    { table: "record_room_view", before: "2024-11-28T00:00:00.000Z" },
    { table: "mechanic_link_view", before: "2024-11-28T00:00:00.000Z" },
  ]);
});

test("any other retention error does not trim anything directly", async () => {
  let touched = false;
  const svc = {
    rpc: async () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }),
    from: () => ((touched = true), {}),
  } as unknown as Svc;
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal(await runRetention(svc), null);
  } finally {
    console.error = original;
  }
  assert.equal(touched, false);
});

test("the daily job runs retention every day and no longer trims view logs itself", () => {
  const src = readFileSync(new URL("../src/app/api/cron/daily/route.ts", import.meta.url), "utf8");
  assert.match(src, /await runRetention\(supabase\)/);
  assert.doesNotMatch(src, /from\(table\)\.delete/);
  assert.doesNotMatch(src, /"record_room_view", "mechanic_link_view"/);
});
