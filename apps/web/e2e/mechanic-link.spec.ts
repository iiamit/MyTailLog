import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";
import { request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { createHash, randomBytes } from "node:crypto";

// PEN-04 / PEN-05: the account-free mechanic link (/m/<token>) for an anonymous visitor. A live link renders with
// the private-link headers and a nonce CSP; an expired, a revoked and an unknown link all answer 410 with one page;
// photos under an ended link are gone too; the owner's photo and reporter toggles decide what the visitor sees. Links
// are seeded with the service key on the scratch aircraft (the owner flow that creates them is covered by
// squawks.spec.ts), so each case controls its own end date and toggles.

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const newToken = () => Array.from(randomBytes(22), (b) => B62[b % 62]).join("");
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const DAY = 86_400_000;
const ANONYMOUS = { cookies: [], origins: [] };

test("mechanic link: anonymous, expired and revoked", async ({ scratch, baseURL }) => {
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const { data: ac } = await admin.from("aircraft").select("owner_id").eq("id", scratch.id).single();
  const { data: squawk, error: sqError } = await admin
    .from("squawk")
    .insert({ aircraft_id: scratch.id, description: "Left brake squeals on rollout", severity: "medium" })
    .select("id")
    .single();
  expect(sqError).toBeNull();

  const now = Date.now();
  const link = async (o: { createdAt: number; expiresAt: number; revoked?: boolean }) => {
    const token = newToken();
    const { error } = await admin.from("mechanic_link").insert({
      aircraft_id: scratch.id, kind: "squawk", squawk_ids: [squawk!.id], recipient_label: "E2E mechanic",
      token_hash: hash(token), token_enc: "e2e-not-a-real-ciphertext", created_by: ac!.owner_id,
      created_at: new Date(o.createdAt).toISOString(), expires_at: new Date(o.expiresAt).toISOString(),
      revoked_at: o.revoked ? new Date(now - DAY).toISOString() : null,
    });
    expect(error).toBeNull();
    return token;
  };
  const live = await link({ createdAt: now, expiresAt: now + 7 * DAY });
  const expired = await link({ createdAt: now - 10 * DAY, expiresAt: now - DAY });
  const revoked = await link({ createdAt: now, expiresAt: now + 7 * DAY, revoked: true });

  const visitor: APIRequestContext = await playwrightRequest.newContext({ baseURL, storageState: ANONYMOUS });
  try {
    // Anonymous visitor on a live link: the page, read-only, with the private-link headers.
    const opened = await visitor.get(`/m/${live}`);
    expect(opened.status()).toBe(200);
    const html = await opened.text();
    expect(html).toContain(scratch.tail);
    expect(html).toContain("Left brake squeals on rollout");
    expect(opened.headers()["referrer-policy"]).toBe("no-referrer");
    expect(opened.headers()["x-robots-tag"]).toContain("noindex");
    // PEN-05: the page CSP carries this request's nonce, and Next stamped it on its scripts.
    const csp = opened.headers()["content-security-policy"] ?? "";
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce, csp).toBeTruthy();
    expect(csp).toContain("'strict-dynamic'");
    expect(html).toContain(`nonce="${nonce}"`);
    const again = await visitor.get(`/m/${live}`);
    expect(/'nonce-([^']+)'/.exec(again.headers()["content-security-policy"] ?? "")?.[1]).not.toBe(nonce);

    // Expired, revoked and never-issued links: 410 Gone, one identical page, nothing of the aircraft.
    const bodies: string[] = [];
    for (const token of [expired, revoked, newToken()]) {
      const res = await visitor.get(`/m/${token}`);
      expect(res.status(), `/m/<${token === expired ? "expired" : token === revoked ? "revoked" : "unknown"}>`).toBe(410);
      expect(res.headers()["referrer-policy"]).toBe("no-referrer");
      expect(res.headers()["x-robots-tag"]).toContain("noindex");
      const body = await res.text();
      expect(body).toContain("This link has ended");
      expect(body).not.toContain(scratch.tail);
      expect(body).not.toContain("Left brake");
      bodies.push(body);
      expect((await visitor.get(`/m/${token}/photo/${squawk!.id}`)).status()).toBe(404);
    }
    expect(new Set(bodies).size).toBe(1);
  } finally {
    await visitor.dispose();
  }
});

test("mechanic link: the owner's toggles decide what an anonymous visitor sees", async ({ scratch, baseURL }) => {
  // include_photos and include_reporter (0076) gate the reporter's name and the squawk photos, on the page and on the
  // photo route (lib/mechanicLink.ts linkPhoto). The photo row points at a path with no stored bytes: the page lists
  // it (a thumbnail link) without the file having to exist.
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const { data: ac } = await admin.from("aircraft").select("owner_id").eq("id", scratch.id).single();
  const reporter = `Reporter ${randomBytes(3).toString("hex")}`;
  const { data: squawk, error: sqError } = await admin
    .from("squawk")
    .insert({ aircraft_id: scratch.id, description: "Nav light flickers in turbulence", severity: "low", reporter_name: reporter })
    .select("id")
    .single();
  expect(sqError).toBeNull();
  const { data: photo, error: phError } = await admin
    .from("squawk_photo")
    .insert({ aircraft_id: scratch.id, squawk_id: squawk!.id, storage_path: `${scratch.id}/squawk-photos/e2e-${newToken()}.jpg` })
    .select("id")
    .single();
  expect(phError).toBeNull();

  const now = Date.now();
  const link = async (toggles: { include_photos: boolean; include_reporter: boolean }) => {
    const token = newToken();
    const { error } = await admin.from("mechanic_link").insert({
      aircraft_id: scratch.id, kind: "squawk", squawk_ids: [squawk!.id], recipient_label: "E2E mechanic",
      token_hash: hash(token), token_enc: "e2e-not-a-real-ciphertext", created_by: ac!.owner_id,
      created_at: new Date(now).toISOString(), expires_at: new Date(now + 7 * DAY).toISOString(), ...toggles,
    });
    expect(error).toBeNull();
    return token;
  };
  const everything = await link({ include_photos: true, include_reporter: true });
  const bare = await link({ include_photos: false, include_reporter: false });

  const visitor: APIRequestContext = await playwrightRequest.newContext({ baseURL, storageState: ANONYMOUS });
  try {
    const on = await visitor.get(`/m/${everything}`);
    expect(on.status()).toBe(200);
    const onHtml = await on.text();
    expect(onHtml).toContain("Nav light flickers in turbulence");
    expect(onHtml).toContain(`by ${reporter}`);
    expect(onHtml).toContain(`/m/${everything}/photo/${photo!.id}`);

    const off = await visitor.get(`/m/${bare}`);
    expect(off.status()).toBe(200);
    const offHtml = await off.text();
    expect(offHtml).toContain("Nav light flickers in turbulence");
    expect(offHtml).not.toContain(reporter);
    expect(offHtml).not.toContain(photo!.id);
    // The photo route refuses a photo the link leaves out, whatever the visitor guesses.
    expect((await visitor.get(`/m/${bare}/photo/${photo!.id}`)).status()).toBe(404);
    expect((await visitor.get(`/m/${bare}/photo/${photo!.id}?thumb`)).status()).toBe(404);
  } finally {
    await visitor.dispose();
  }
});

test("mechanic link: a v2 page loads with the nonce CSP and no CSP violations", async ({ page }) => {
  // The fixture fails the test on any securitypolicyviolation event, so this proves Next's inline scripts carry the
  // nonce on a signed-in v2 route (PEN-05 acceptance: no inline-script CSP violations on v2 routes).
  const res = await chooseDesign(page, "v2", "/hangar");
  expect(res?.headers()["content-security-policy"] ?? "").toMatch(/'nonce-[^']+' 'strict-dynamic'/);
  await expect(page.getByRole("heading", { name: /^(Hangar|Welcome to MyTailLog)$/ })).toBeVisible();
});
