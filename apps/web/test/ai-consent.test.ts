import "./helpers/route-harness";
import { beforeEach, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { sessionCookie, setCookies } from "./helpers/route-harness";
import { FakeSupabase } from "./helpers/fake-supabase";
import { GET, PUT } from "../src/app/api/settings/ai-consent/route";
import { AI_CONSENT_VERSION, hasAiConsent, hasPlatformAiConsent, requireAiConsent } from "../src/lib/extraction/aiConsent";
import { prepareAi, runWithAiContext } from "../src/lib/extraction/aiContext";
import { encryptSecret } from "../src/lib/crypto";
import { createServiceClient } from "../src/lib/supabase/service";
import { generateAi } from "../src/lib/extraction/ai";

const USER = { id: "00000000-0000-4000-8000-000000000099", email: "new@example.test", token: "consent-user" };
const OTHER = { id: "00000000-0000-4000-8000-000000000098", email: "other@example.test", token: "consent-other" };
let db: FakeSupabase;
const originalKey = process.env.OPENAI_API_KEY;
beforeEach(() => {
  db = new FakeSupabase(); db.users = [USER, OTHER]; db.insert("app_setting", { key: "shared_ai_provider", value: "openai" }); db.install();
  process.env.OPENAI_API_KEY = "sk-test";
});
afterEach(() => { db.uninstall(); if (originalKey) process.env.OPENAI_API_KEY = originalKey; else delete process.env.OPENAI_API_KEY; });
const request = (body?: unknown, token = USER.token) => new Request("http://localhost/api/settings/ai-consent", {
  method: body ? "PUT" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const grant = (granted = true) => PUT(request({ userId: USER.id, version: AI_CONSENT_VERSION, providers: ["anthropic", "openai"], granted }));

test("new accounts are unconsented and unauthenticated callers cannot read or grant", async () => {
  assert.equal((await GET(request(undefined, "unknown"))).status, 401);
  assert.equal((await PUT(request({ granted: true }, "unknown"))).status, 401);
  const response = await GET(request()); assert.equal(response.headers.get("cache-control"), "private, no-store");
  const status = await response.json(); assert.equal(status.consented, false); assert.equal(status.exempt, false);
  assert.deepEqual(status.providers.map((p: { id: string }) => p.id), ["anthropic", "openai"]);
  assert.equal(await hasAiConsent(USER.id, "openai"), false);
});
test("explicit exemption preserves existing accounts without inventing a grant", async () => {
  db.insert("ai_consent_exemption", { user_id: USER.id });
  const status = await (await GET(request())).json(); assert.equal(status.exempt, true); assert.equal(status.consented, true);
  assert.equal(await hasAiConsent(USER.id, "anthropic"), true); assert.equal(await hasAiConsent(USER.id, "openai"), true);
  assert.equal(db.tables.ai_consent?.length ?? 0, 0);
  assert.equal(await hasAiConsent(OTHER.id, "openai"), false);
});
test("permission accepts only the current disclosure and both named providers", async () => {
  for (const body of [{ userId: USER.id, version: "old", providers: ["anthropic", "openai"], granted: true },
    { userId: USER.id, version: AI_CONSENT_VERSION, providers: ["openai"], granted: true },
    { userId: USER.id, version: AI_CONSENT_VERSION, providers: ["openai", "evil"], granted: true }]) {
    assert.equal((await PUT(request(body))).status, 409);
  }
  assert.equal((await grant()).status, 200);
  assert.equal(await hasAiConsent(USER.id, "openai"), true); assert.equal(await hasAiConsent(USER.id, "anthropic"), true);
  assert.equal(await hasAiConsent(OTHER.id, "openai"), false);
  assert.ok(db.writes.every((w) => w.who === "service"));
});
test("revocation clears all provider grants and any exemption", async () => {
  await grant(); db.insert("ai_consent_exemption", { user_id: USER.id });
  assert.equal((await grant(false)).status, 200);
  assert.equal(await hasAiConsent(USER.id, "openai"), false); assert.equal(await hasAiConsent(USER.id, "anthropic"), false);
  await assert.rejects(requireAiConsent(USER.id, "openai"), /Open https?:\/\/[^ ]+\/ai-permission in a browser, sign in to this same account and agree, then retry\. Your original files are unchanged\./);
});
test("stale or revoked grants fail closed and cannot authorize a different account", async () => {
  db.insert("ai_consent", { user_id: USER.id, provider: "openai", version: "old", revoked_at: null });
  assert.equal(await hasAiConsent(USER.id, "openai"), false);
  db.tables.ai_consent[0].version = AI_CONSENT_VERSION; db.tables.ai_consent[0].revoked_at = new Date().toISOString();
  assert.equal(await hasAiConsent(USER.id, "openai"), false);
});
test("server AI gate refuses missing permission before usage reservation", async () => {
  const gate = await prepareAi({} as never, USER.id).catch(() => null);
  assert.ok(gate && "error" in gate && gate.status === 403 && gate.code === "ai_consent_required");
  assert.equal(db.rpcCalls.some((c) => c.fn.startsWith("reserve_ai")), false);
});
test("each dispatch rechecks permission, including revocation after admission and queued work", async () => {
  await grant();
  await runWithAiContext({ userId: USER.id, provider: "openai", apiKey: "sk-test" }, async () => {
    await grant(false);
    await assert.rejects(generateAi({ modelKind: "text", systemPrompt: "read", content: [{ type: "text", text: "private" }], maxOutputTokens: 10 }), /AI data-sharing permission/);
  });
  assert.deepEqual(db.external, [], "no document or question was sent to a provider");
});


test("cookie-authenticated permission rejects foreign origins and non-JSON forms", async () => {
  setCookies([sessionCookie(USER)]);
  try {
    for (const origin of ["https://attacker.example", "null"]) {
      const response = await PUT(new Request("http://localhost/api/settings/ai-consent", { method: "PUT", headers: {
        origin, "content-type": "application/json" }, body: JSON.stringify({ userId: USER.id, version: AI_CONSENT_VERSION, providers: ["anthropic", "openai"], granted: true }) }));
      assert.equal(response.status, 403);
    }
    assert.equal((await PUT(new Request("http://localhost/api/settings/ai-consent", { method: "PUT", headers: {
      "content-type": "text/plain" }, body: '{}' }))).status, 415);
    assert.equal(await hasAiConsent(USER.id, "openai"), false);
    assert.equal((await PUT(new Request("http://localhost/api/settings/ai-consent", { method: "PUT", headers: {
      origin: process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost", "content-type": "application/json" }, body: JSON.stringify({ userId: USER.id, version: AI_CONSENT_VERSION, providers: ["anthropic", "openai"], granted: true }) }))).status, 200);
  } finally { setCookies([]); }
});
test("platform permission checks both providers, but existing exemptions need no grant", async () => {
  assert.equal(await hasPlatformAiConsent(USER.id), false);
  await grant(); assert.equal(await hasPlatformAiConsent(USER.id), true);
  db.tables.ai_consent[0].revoked_at = new Date().toISOString(); assert.equal(await hasPlatformAiConsent(USER.id), false);
  db.insert("ai_consent_exemption", { user_id: USER.id }); assert.equal(await hasPlatformAiConsent(USER.id), true);
});


test("a personal API key never bypasses permission, and a provider grant cannot authorize another provider", async () => {
  const saved = process.env.ENCRYPTION_KEY;
  process.env.ENCRYPTION_KEY = "test-encryption-key-with-enough-length";
  try {
    const cipher = encryptSecret("sk-own-test");
    db.rpc.ai_key_cipher = () => ({ data: cipher });
    db.rpc.ai_key_provider = () => ({ data: "openai" });
    assert.equal((await prepareAi(createServiceClient(), USER.id) as { code: string }).code, "ai_consent_required");
    db.insert("ai_consent", { user_id: USER.id, provider: "anthropic", version: AI_CONSENT_VERSION, revoked_at: null });
    assert.equal((await prepareAi(createServiceClient(), USER.id) as { code: string }).code, "ai_consent_required");
    await grant();
    const gate = await prepareAi(createServiceClient(), USER.id);
    assert.ok(!("error" in gate) && gate.ownKey === true && gate.provider === "openai");
  } finally { if (saved) process.env.ENCRYPTION_KEY = saved; else delete process.env.ENCRYPTION_KEY; }
});


test("a permission form from account A cannot grant permission after switching to B", async () => {
  const stale = { userId: USER.id, version: AI_CONSENT_VERSION, providers: ["anthropic", "openai"], granted: true };
  const response = await PUT(request(stale, OTHER.token));
  assert.equal(response.status, 409);
  assert.equal(await hasPlatformAiConsent(OTHER.id), false);
  assert.equal(db.rpcCalls.some((c) => c.fn === "set_ai_consent"), false);
  const current = await (await GET(request(undefined, OTHER.token))).json();
  assert.equal(current.userId, OTHER.id);
});
