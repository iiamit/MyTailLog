// NAT-12: the full device record (05 §10.1). POST /api/push stores the app version, locale and IANA time zone with the
// token; values the server can't use are stored as null instead of refusing the registration; a database without 0210
// still registers the token.
import "./helpers/route-harness";
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { USERS, buildWorld } from "./helpers/authz-world";
import type { FakeSupabase } from "./helpers/fake-supabase";
import { POST } from "../src/app/api/push/route";
import { deviceAppVersion, deviceLocale, deviceRecord, deviceTimeZone } from "../src/lib/pushDevice";

let db: FakeSupabase;
beforeEach(() => {
  db = buildWorld();
  db.install();
});
afterEach(() => db.uninstall());

const register = (body: unknown) =>
  POST(new NextRequest("http://localhost:3000/api/push", {
    method: "POST",
    headers: { authorization: `Bearer ${USERS.owner.token}`, origin: "http://localhost:3000", "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
const row = (token: string) => (db.tables.device_token ?? []).find((r) => r.token === token);

test("the phone's app version, locale and time zone are stored with its token", async () => {
  const res = await register({ token: "tok-a", platform: "android", appVersion: "2.0.0", locale: "en_US", timeZone: "America/New_York" });
  assert.equal(res.status, 200);
  const r = row("tok-a")!;
  assert.equal(r.user_id, USERS.owner.id);
  assert.equal(r.platform, "android");
  assert.equal(r.app_version, "2.0.0");
  assert.equal(r.locale, "en-US");
  assert.equal(r.time_zone, "America/New_York");
});

test("an older build that sends only token and platform still registers", async () => {
  assert.equal((await register({ token: "tok-old", platform: "ios" })).status, 200);
  const r = row("tok-old")!;
  assert.equal(r.app_version, null);
  assert.equal(r.time_zone, null);
});

test("unusable details are dropped, not refused", async () => {
  assert.equal((await register({ token: "tok-b", platform: "ios", appVersion: "<script>", locale: 7, timeZone: "GMT+05:30" })).status, 200);
  const r = row("tok-b")!;
  assert.deepEqual([r.app_version, r.locale, r.time_zone], [null, null, null]);
});

test("a database without 0210 (PGRST202) registers the token without the details", async () => {
  const real = db.rpc.register_device_token;
  db.rpc.register_device_token = (args, ctx) =>
    "p_app_version" in args ? { error: { code: "PGRST202", message: "Could not find the function" }, status: 404 } : real(args, ctx);
  assert.equal((await register({ token: "tok-c", platform: "ios", appVersion: "2.0.0" })).status, 200);
  assert.equal(row("tok-c")!.user_id, USERS.owner.id);
});

test("missing token and unknown platform are refused", async () => {
  assert.equal((await register({ platform: "ios" })).status, 400);
  assert.equal((await register({ token: "t", platform: "windows" })).status, 400);
});

test("device details: what passes and what is dropped", () => {
  assert.equal(deviceAppVersion("2.0.1 (108)"), "2.0.1 (108)");
  assert.equal(deviceAppVersion("2.1.0-beta.2"), "2.1.0-beta.2");
  assert.equal(deviceAppVersion("v2"), null);
  assert.equal(deviceAppVersion("1".repeat(40)), null);
  assert.equal(deviceLocale("zh-Hant-TW"), "zh-Hant-TW");
  assert.equal(deviceLocale("x"), null);
  assert.equal(deviceTimeZone("UTC"), "UTC");
  assert.equal(deviceTimeZone("Europe/Berlin"), "Europe/Berlin");
  assert.equal(deviceTimeZone("Not/AZone"), null);
  assert.equal(deviceTimeZone("../../etc"), null);
  assert.equal(deviceRecord({ token: "  t  " })!.platform, "ios");
  assert.equal(deviceRecord({ token: "x".repeat(5000) }), null);
  assert.equal(deviceRecord(null), null);
});
