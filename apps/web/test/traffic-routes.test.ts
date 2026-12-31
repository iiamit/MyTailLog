import "./helpers/route-harness";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildWorld, USERS, A } from "./helpers/authz-world";
import { GET as status } from "../src/app/api/aircraft/[id]/status/route";
import { GET as access } from "../src/app/api/sync/access/route";
import { GET as queue } from "../src/app/api/aircraft/[id]/reading-queue/route";

const request = (path: string, token = USERS.owner.token) => new Request(`http://localhost/api/aircraft/${A}/${path}`, { headers: { authorization: `Bearer ${token}` } });
const params = { params: Promise.resolve({ id: A }) };

test("status reuses due tables across bearer requests, invalidates on writes and rechecks access", async () => {
  const db = buildWorld();
  db.insert("change_log", { id: "seq1", aircraft_id: A, seq: 1 });
  db.install();
  const fetch = globalThis.fetch;
  let entryReads = 0;
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    if (new URL(req.url).pathname === "/rest/v1/log_entry") entryReads++;
    return fetch(input, init);
  };
  try {
    const first = await status(request("status"), params);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("cache-control"), "private, no-store");
    const a = await first.json();
    const second = await status(request("status?fresh=1"), params);
    assert.equal(second.status, 200);
    const b = await second.json();
    assert.equal(entryReads, 1, "the second request does not transfer the logbook again");
    assert.deepEqual({ ...a, computedAt: null }, { ...b, computedAt: null });
    assert.ok(Date.parse(b.computedAt) >= Date.parse(a.computedAt));
    assert.ok(b.visits, "visit details survive the cached path");
    db.tables.change_log[0].seq = 2;
    assert.equal((await status(request("status"), params)).status, 200);
    assert.equal(entryReads, 2, "a committed write reloads tables");
    assert.equal((await status(request("status", USERS.outsider.token), params)).status, 404);
    db.tables.aircraft = db.tables.aircraft.filter((a) => a.id !== A);
    assert.equal((await status(request("status"), params)).status, 404, "warm cache never grants revoked access");
    assert.equal(entryReads, 2);
  } finally { db.uninstall(); }
});

test("reading allowance transfers one timestamp with an exact full count and tenant filter", async () => {
  const db = buildWorld();
  const oldest = Date.now() - 20 * 3_600_000;
  db.tables.ai_usage = Array.from({ length: 1501 }, (_, i) => ({ user_id: USERS.owner.id, created_at: new Date(oldest + i * 1000).toISOString() }));
  db.tables.ai_usage.push({ user_id: USERS.outsider.id, created_at: new Date(oldest).toISOString() });
  db.tables.ai_usage.push({ user_id: USERS.owner.id, created_at: new Date(oldest - 2 * 86_400_000).toISOString() });
  db.install();
  const fetch = globalThis.fetch;
  let rows = 0;
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const response = await fetch(input, init);
    if (new URL(req.url).pathname === "/rest/v1/ai_usage") {
      assert.equal(new URL(req.url).searchParams.get("limit"), "1");
      assert.equal(req.headers.get("prefer"), "count=exact");
      rows += (await response.clone().json()).length;
    }
    return response;
  };
  try {
    const response = await queue(request("reading-queue"), params);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.allowance.usedCalls, 1501);
    assert.equal(body.allowance.nextFreeAt, new Date(oldest + 86_400_000).toISOString());
    assert.equal(rows, 1);
    assert.equal(body.batches[0].uploaded, 1, "batch progress remains intact");
    const syncResponse = await access(request("unused"));
    assert.equal(syncResponse.status, 200);
    const sync = await syncResponse.json();
    assert.equal(sync.allowance.callsToday, 1501);
    assert.equal(sync.aiAllowance.used, 1501);
    assert.equal(sync.aiAllowance.nextFreeAt, body.allowance.nextFreeAt);
    assert.equal(rows, 2, "native access also transfers only one timestamp");
    assert.equal((await queue(request("reading-queue", USERS.outsider.token), params)).status, 404);
  } finally { db.uninstall(); }
});
