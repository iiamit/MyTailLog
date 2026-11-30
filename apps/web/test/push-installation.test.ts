// PEN-09: a push token bound to an app installation (0225) can't be taken by another account that only knows the
// token. The route passes installation_id through, answers 409 token_in_use on a refused claim, and never returns
// database text.
import "./helpers/route-harness";
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { USERS, buildWorld } from "./helpers/authz-world";
import type { FakeSupabase } from "./helpers/fake-supabase";
import { POST } from "../src/app/api/push/route";

const PHONE = "0225aaaa-0000-4000-a000-000000000001";
let db: FakeSupabase;
beforeEach(() => {
  db = buildWorld();
  db.install();
});
afterEach(() => db.uninstall());

const register = (who: { token: string }, body: Record<string, unknown>) =>
  POST(new NextRequest("http://localhost:3000/api/push", {
    method: "POST",
    headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
const row = (token: string) => (db.tables.device_token ?? []).find((r) => r.token === token);

test("POST /api/push binds the token to the installation the app sends", async () => {
  const res = await register(USERS.owner, { token: "apns-1", platform: "ios", installation_id: PHONE.toUpperCase() });
  assert.equal(res.status, 200);
  assert.equal(row("apns-1")?.installation_id, PHONE, "stored lower-case");
});

test("POST /api/push: another account with the token but not the installation gets 409 and the row stays", async () => {
  await register(USERS.owner, { token: "apns-1", platform: "ios", installation_id: PHONE });
  for (const body of [{ token: "apns-1", platform: "ios" }, { token: "apns-1", platform: "ios", installation_id: "0225cccc-0000-4000-a000-000000000009" }]) {
    const res = await register(USERS.outsider, body);
    assert.equal(res.status, 409);
    const json = (await res.json()) as { code: string; error: string };
    assert.equal(json.code, "token_in_use");
    assert.equal(json.error, "This device is registered for notifications by another installation.", "fixed copy, not database text");
    assert.equal(row("apns-1")?.user_id, USERS.owner.id);
  }
  // The same phone signed into the second account still hands the token over.
  assert.equal((await register(USERS.outsider, { token: "apns-1", platform: "ios", installation_id: PHONE })).status, 200);
  assert.equal(row("apns-1")?.user_id, USERS.outsider.id);
});

test("POST /api/push refuses a malformed installation id", async () => {
  const res = await register(USERS.owner, { token: "apns-2", platform: "ios", installation_id: "not-a-uuid" });
  assert.equal(res.status, 400);
  assert.equal(row("apns-2"), undefined);
});

test("POST /api/push: a binding made by taking another account's unbound token doesn't lock out the real phone", async () => {
  const OTHER = "0225cccc-0000-4000-a000-000000000002";
  assert.equal((await register(USERS.owner, { token: "fcm-legacy", platform: "android" })).status, 200);
  // Claim first without an id, then bind: the binding still doesn't lock.
  assert.equal((await register(USERS.outsider, { token: "fcm-legacy", platform: "android" })).status, 200);
  assert.equal((await register(USERS.outsider, { token: "fcm-legacy", platform: "android", installation_id: OTHER })).status, 200);
  assert.equal(row("fcm-legacy")?.binding_provisional, true, "taken from another account: provisional");
  // The phone that really holds the token registers with its own installation id and takes it back.
  assert.equal((await register(USERS.owner, { token: "fcm-legacy", platform: "android", installation_id: PHONE })).status, 200);
  assert.equal(row("fcm-legacy")?.user_id, USERS.owner.id);
  // A token its holder binds itself is firm: another account is refused.
  assert.equal((await register(USERS.owner, { token: "fcm-own", platform: "android", installation_id: PHONE })).status, 200);
  assert.equal(row("fcm-own")?.binding_provisional, false);
  assert.equal((await register(USERS.outsider, { token: "fcm-own", platform: "android", installation_id: OTHER })).status, 409);
});
