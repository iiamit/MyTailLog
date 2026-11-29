// Account deletion needs a recent sign-in (W15). A stale session is refused with 401 `reauth_required`, which the
// phones' existing deletion flow already reads as "Sign in again, then delete your account. Nothing was deleted."
import "./helpers/route-harness";
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { USERS, buildWorld } from "./helpers/authz-world";
import type { FakeSupabase } from "./helpers/fake-supabase";
import { RECENT_SIGN_IN_BEARER_MS, RECENT_SIGN_IN_MS, requireRecentSignIn, sessionSignedInAt } from "../src/lib/accountDeletion";
import { POST } from "../src/app/api/account/delete/route";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const jwt = (claims: Record<string, unknown>) =>
  `${Buffer.from('{"alg":"HS256"}').toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
const uid = "00000000-0000-4000-8000-000000000001";

test("sessionSignedInAt: the session's own amr time wins over the account's last sign-in", () => {
  const token = jwt({ sub: uid, amr: [{ method: "password", timestamp: NOW / 1000 - 3600 }, { method: "otp", timestamp: NOW / 1000 - 60 }] });
  assert.equal(sessionSignedInAt(token, { id: uid, last_sign_in_at: "2020-01-01T00:00:00Z" }), NOW - 60_000);
  // A phone that signed in long ago and only refreshed stays stale even after a fresh web sign-in.
  const old = jwt({ sub: uid, amr: [{ method: "password", timestamp: NOW / 1000 - 90 * 86400 }] });
  assert.equal(sessionSignedInAt(old, { id: uid, last_sign_in_at: new Date(NOW).toISOString() }), NOW - 90 * 86400_000);
});

test("sessionSignedInAt: another user's claims, or no amr, fall back to last_sign_in_at", () => {
  const foreign = jwt({ sub: "someone-else", amr: [{ method: "password", timestamp: NOW / 1000 }] });
  assert.equal(sessionSignedInAt(foreign, { id: uid, last_sign_in_at: "2026-01-01T00:00:00Z" }), Date.parse("2026-01-01T00:00:00Z"));
  assert.equal(sessionSignedInAt("opaque-token", { id: uid, last_sign_in_at: null }), null);
  assert.equal(sessionSignedInAt(jwt({ sub: uid, amr: ["password"] }), { id: uid }), null);
});

test("sessionSignedInAt: a token refresh never counts as a sign-in", () => {
  // A stolen refresh token mints sessions whose newest amr entry may be a refresh; only the password time counts.
  const refreshed = jwt({
    sub: uid,
    amr: [{ method: "password", timestamp: NOW / 1000 - 30 * 86400 }, { method: "token_refresh", timestamp: NOW / 1000 }],
  });
  assert.equal(sessionSignedInAt(refreshed, { id: uid }), NOW - 30 * 86400_000);
  assert.ok("error" in requireRecentSignIn(sessionSignedInAt(refreshed, { id: uid }), NOW, RECENT_SIGN_IN_BEARER_MS));
  // Only refreshes or unknown methods: not recent, and last_sign_in_at (maybe another device) doesn't stand in.
  const onlyRefresh = jwt({ sub: uid, amr: [{ method: "token_refresh", timestamp: NOW / 1000 }, { method: "made_up", timestamp: NOW / 1000 }] });
  assert.equal(sessionSignedInAt(onlyRefresh, { id: uid, last_sign_in_at: new Date(NOW).toISOString() }), null);
});

test("requireRecentSignIn: the apps' bearer window is 24 hours, the web's 10 minutes", () => {
  const twoHours = NOW - 2 * 3600_000;
  assert.deepEqual(requireRecentSignIn(twoHours, NOW, RECENT_SIGN_IN_BEARER_MS), { ok: true });
  assert.ok("error" in requireRecentSignIn(twoHours, NOW, RECENT_SIGN_IN_MS));
  assert.ok("error" in requireRecentSignIn(NOW - RECENT_SIGN_IN_BEARER_MS - 1000, NOW, RECENT_SIGN_IN_BEARER_MS));
});

test("requireRecentSignIn: within 10 minutes passes; older, unknown or future times are refused", () => {
  assert.deepEqual(requireRecentSignIn(NOW - RECENT_SIGN_IN_MS + 1000, NOW), { ok: true });
  for (const at of [NOW - RECENT_SIGN_IN_MS - 1000, null, NOW + 5 * 60_000]) {
    const r = requireRecentSignIn(at, NOW);
    assert.ok("error" in r);
    assert.equal(r.status, 401);
    assert.equal(r.code, "reauth_required");
  }
});

let db: FakeSupabase;
beforeEach(() => {
  db = buildWorld();
  db.install();
});
afterEach(() => {
  db.uninstall();
  delete (USERS.viewer as { lastSignInAt?: string }).lastSignInAt;
});

const del = () =>
  POST(new NextRequest("http://localhost:3000/api/account/delete", {
    method: "POST",
    headers: { authorization: `Bearer ${USERS.viewer.token}`, "content-type": "application/json" },
    body: JSON.stringify({ confirm: "delete" }),
  }));

test("POST /api/account/delete: an app session that signed in two days ago is refused and nothing is deleted", async () => {
  (USERS.viewer as { lastSignInAt?: string }).lastSignInAt = new Date(Date.now() - 48 * 3600_000).toISOString();
  const res = await del();
  assert.equal(res.status, 401);
  assert.equal(((await res.json()) as { code: string }).code, "reauth_required");
  assert.deepEqual(db.writes.filter((w) => w.who === "service"), [], "the service client is never reached");
});

test("POST /api/account/delete: an app session that signed in two hours ago still deletes (no in-app re-auth in 2.0)", async () => {
  (USERS.viewer as { lastSignInAt?: string }).lastSignInAt = new Date(Date.now() - 2 * 3600_000).toISOString();
  const res = await del();
  assert.equal(res.status, 200);
});

test("POST /api/account/delete: a fresh sign-in deletes the caller's account", async () => {
  const res = await del();
  assert.equal(res.status, 200);
  assert.ok(db.writes.some((w) => w.table === "auth.users" && w.rows[0]?.id === USERS.viewer.id));
});
