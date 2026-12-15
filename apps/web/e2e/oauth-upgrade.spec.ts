import { test, expect } from "./fixtures";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { encryptSecret } from "../src/lib/crypto";

test("old-provider restored refresh token survives upgrade through the persisted adapter", async ({ request, scratch }) => {
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const clientId = `upgrade-${randomUUID()}`, grantId = randomUUID(), tokenId = randomUUID();
  const secret = randomUUID() + randomUUID();
  const { data: aircraft, error: ownerError } = await admin.from("aircraft").select("owner_id").eq("id", scratch.id).single();
  expect(ownerError).toBeNull();
  const fixture = JSON.parse(readFileSync("test/fixtures/oauth-9.15.1.json", "utf8"));
  const issued = Math.floor(Date.now() / 1000) - 30 * 86400;
  const expires = issued + 365 * 86400;
  const priorKey = process.env.ENCRYPTION_KEY;
  process.env.ENCRYPTION_KEY = process.env.TEST_ENCRYPTION_KEY ?? "e2e-test-encryption-key";
  const cipher = encryptSecret(secret);
  if (priorKey === undefined) delete process.env.ENCRYPTION_KEY;
  else process.env.ENCRYPTION_KEY = priorKey;
  try {
    const { error: clientError } = await admin.from("oauth_client").insert({
      client_id: clientId, client_secret_cipher: cipher, name: "Synthetic upgrade compatibility",
      redirect_uris: ["https://client.example/callback"], scopes: ["openid", "offline_access", "aircraft:read", "hours:write"],
      is_confidential: true, owner_id: aircraft!.owner_id,
    });
    expect(clientError).toBeNull();
    const rows = fixture.records.map(([key, payload]: [string, Record<string, unknown>]) => {
      const type = key.split(":")[0];
      return {
        id: type === "Grant" ? grantId : tokenId, type, expires_at: new Date(expires * 1000).toISOString(),
        grant_id: type === "Grant" ? null : grantId,
        payload: { ...payload, accountId: aircraft!.owner_id, clientId, iat: issued, exp: expires,
          jti: type === "Grant" ? grantId : tokenId, ...(type === "RefreshToken" ? { grantId, iiat: issued } : {}) },
      };
    });
    expect((await admin.from("oidc_payloads").insert(rows)).error).toBeNull();
    expect((await admin.from("oauth_aircraft_grant").insert({
      account_id: aircraft!.owner_id, client_id: clientId, aircraft_id: scratch.id, scopes: ["aircraft:read", "hours:write"],
    })).error).toBeNull();
    const response = await request.post("/api/oidc/token", {
      headers: { authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}` },
      form: { grant_type: "refresh_token", refresh_token: tokenId },
    });
    expect(response.status(), await response.text()).toBe(200);
    const tokens = await response.json();
    expect(tokens.access_token).toBeTruthy();
    expect(tokens.refresh_token).toBe(tokenId);
    const list = await request.get("/api/v1/aircraft", { headers: { authorization: `Bearer ${tokens.access_token}` } });
    expect(list.status(), await list.text()).toBe(200);
    expect((await list.json()).aircraft.map((a: { id: string }) => a.id)).toContain(scratch.id);
  } finally {
    const cleanup = [];
    cleanup.push((await admin.from("oidc_payloads").delete().eq("grant_id", grantId)).error);
    cleanup.push((await admin.from("oidc_payloads").delete().eq("type", "Grant").eq("id", grantId)).error);
    cleanup.push((await admin.from("oauth_aircraft_grant").delete().eq("client_id", clientId)).error);
    cleanup.push((await admin.from("oauth_client").delete().eq("client_id", clientId)).error);
    expect(cleanup.filter(Boolean), "synthetic upgrade data must be removed").toEqual([]);
  }
});
