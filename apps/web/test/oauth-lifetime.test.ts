import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import Provider, { type ClientMetadata } from "oidc-provider";
import { oauthTokenTTL } from "../src/lib/oauth/provider";

const DAY = 24 * 3600;
const START = Date.UTC(2026, 0, 1);

// Exercise the installed provider's real refresh handler, changing only persistence
// and the clock: no hosted database, real credentials, or production tokens.
test("OAuth lifetime: confidential offline access survives idle periods without bypassing expiry or revocation", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const records = new Map<string, Record<string, unknown>>();
  class Adapter {
    constructor(private name: string) {}
    async upsert(id: string, payload: Record<string, unknown>) { records.set(`${this.name}:${id}`, structuredClone(payload)); }
    async find(id: string) { return structuredClone(records.get(`${this.name}:${id}`)); }
    async findByUid() { return undefined; }
    async findByUserCode() { return undefined; }
    async destroy(id: string) { records.delete(`${this.name}:${id}`); }
    async consume(id: string) { const row = records.get(`${this.name}:${id}`); if (row) row.consumed = Math.floor(Date.now() / 1000); }
    async revokeByGrantId(id: string) {
      for (const [key, row] of records) if (key.startsWith(`${this.name}:`) && row.grantId === id) records.delete(key);
    }
  }
  const clients: ClientMetadata[] = ["mfb-test", "other-client"].map((client_id) => ({ client_id, client_secret: "synthetic-test-secret", redirect_uris: ["https://client.example/callback"], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "client_secret_basic" }));
  clients.push({ client_id: "public-client", redirect_uris: ["https://client.example/callback"], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" });
  const provider = new Provider("http://localhost", {
    adapter: Adapter, clients, ttl: oauthTokenTTL, clockTolerance: 0,
    scopes: ["offline_access", "aircraft:read"],
    features: { devInteractions: { enabled: false } },
    findAccount: async (_ctx, accountId) => ({ accountId, claims: async () => ({ sub: accountId }) }),
  });
  const server = createServer(provider.callback());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const endpoint = `http://127.0.0.1:${address.port}/token`;
  const client = await provider.Client.find("mfb-test");
  assert.ok(client);
  async function seed(which = client!) {
    const grant = new provider.Grant({ accountId: "synthetic-user", clientId: which.clientId });
    grant.addOIDCScope("offline_access aircraft:read");
    await grant.save();
    const token = new provider.RefreshToken({ accountId: "synthetic-user", client: which, grantId: grant.jti, scope: "offline_access aircraft:read", gty: "authorization_code", expiresIn: which.clientAuthMethod === "none" ? 14 * DAY : 365 * DAY });
    return { grant, token: await token.save() };
  }
  async function refresh(token: string, clientId = client!.clientId) {
    const response = await fetch(endpoint, { method: "POST", headers: clientId === "public-client" ? {} : { authorization: `Basic ${Buffer.from(`${clientId}:synthetic-test-secret`).toString("base64")}` }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: token, ...(clientId === "public-client" ? { client_id: clientId } : {}) }) });
    return { status: response.status, body: await response.json() as { error?: string; access_token?: string; refresh_token?: string } };
  }
  async function rejected(token: string, clientId?: string) {
    const result = await refresh(token, clientId);
    assert.equal(result.status, 400);
    assert.equal(result.body.error, "invalid_grant");
  }

  const active = await seed();
  assert.equal(active.grant.exp! - active.grant.iat!, 365 * DAY);
  let current = active.token;
  let rotations = 0;
  for (let day = 1; day <= 16; day++) {
    t.mock.timers.setTime(START + day * DAY * 1000);
    const result = await refresh(current);
    assert.equal(result.status, 200, `nightly refresh day ${day}: ${result.body.error}`);
    assert.ok(result.body.access_token);
    assert.ok(result.body.refresh_token);
    if (result.body.refresh_token !== current) rotations++;
    const stored = await provider.RefreshToken.find(result.body.refresh_token);
    assert.ok(stored);
    assert.equal(stored.exp, active.grant.exp);
    assert.ok(stored.exp! <= active.grant.exp!);
    current = result.body.refresh_token;
  }
  assert.equal(rotations, 0, "confidential refresh tokens need not rotate while far from consent expiry");
  await rejected(current, "other-client");
  assert.equal((await refresh(current)).status, 200, "wrong-client request must not revoke legitimate access");

  t.mock.timers.setTime(START);
  const replay = await seed();
  t.mock.timers.setTime(START + 260 * DAY * 1000);
  const rotated = await refresh(replay.token);
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.body.refresh_token, replay.token);
  await rejected(replay.token);
  await rejected(rotated.body.refresh_token!);

  const revoked = await seed();
  await revoked.grant.destroy();
  await rejected(revoked.token);

  t.mock.timers.setTime(START);
  const publicClient = await provider.Client.find("public-client");
  assert.ok(publicClient);
  const publicExpired = await seed(publicClient);
  t.mock.timers.setTime(START + 15 * DAY * 1000);
  await rejected(publicExpired.token, "public-client");

  t.mock.timers.setTime(START);
  const expired = await seed();
  t.mock.timers.setTime(START + 30 * DAY * 1000);
  assert.equal((await refresh(expired.token)).status, 200, "confidential offline refresh survives a month without updates");

  t.mock.timers.setTime(START);
  const boundary = await seed();
  // Keep refreshing through the year, then assert the final token cannot outlive consent.
  current = boundary.token;
  let boundaryRotations = 0;
  for (let day = 1; day < 365; day++) {
    t.mock.timers.setTime(START + day * DAY * 1000);
    const result = await refresh(current);
    assert.equal(result.status, 200, `grant-boundary refresh day ${day}: ${result.body.error}`);
    if (result.body.refresh_token !== current) boundaryRotations++;
    current = result.body.refresh_token!;
  }
  assert.ok(boundaryRotations > 0, "confidential refresh tokens still rotate when due");
  const last = await provider.RefreshToken.find(current);
  assert.equal(last!.exp, boundary.grant.exp);
  t.mock.timers.setTime(START + 365 * DAY * 1000);
  await rejected(current);
});

test("OAuth refresh TTL fails closed without its authorization grant", () => {
  const ttl = oauthTokenTTL.RefreshToken;
  assert.equal(typeof ttl, "function");
  assert.throws(() => Reflect.apply(ttl as (...args: unknown[]) => unknown, undefined, [{ oidc: { entities: {} } }]), /A grant is required to issue a refresh token/);
});


test("OAuth refresh lifetime keeps public and non-offline clients at 14 days", () => {
  const ttl = oauthTokenTTL.RefreshToken as (...args: unknown[]) => number;
  const ctx = { oidc: { entities: { Grant: { remainingTTL: 365 * DAY } } } };
  assert.equal(ttl(ctx, { scope: "offline_access aircraft:read" }, { clientAuthMethod: "none" }), 14 * DAY);
  assert.equal(ttl(ctx, { scope: "aircraft:read" }, { clientAuthMethod: "client_secret_basic" }), 14 * DAY);
  assert.equal(ttl(ctx, { scope: "offline_access aircraft:read" }, { clientAuthMethod: "client_secret_basic" }), 365 * DAY);
  const ending = { oidc: { entities: { Grant: { remainingTTL: DAY } } } };
  assert.equal(ttl(ending, { scope: "offline_access" }, { clientAuthMethod: "none" }), DAY);
  assert.equal(ttl(ending, { scope: "offline_access" }, { clientAuthMethod: "client_secret_basic" }), DAY);
});
