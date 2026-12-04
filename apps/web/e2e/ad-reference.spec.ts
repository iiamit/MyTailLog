import { createConsentedUser } from "./consent";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { test as plainTest } from "@playwright/test";
import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";

// ad_reference is shared AD text every tracking owner sees. Signed-in users may
// read it but never write it (migration 0122); the server writes verified data
// with the service role. Find ADs must still add the AD.
const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};

test("a signed-in user cannot insert or update ad_reference", async () => {
  const admin = createClient(env("TEST_SUPABASE_URL"), env("TEST_SUPABASE_SECRET_KEY"), { auth: { persistSession: false } });
  const email = `adref-${randomUUID()}@e2e.invalid`;
  const password = randomUUID();
  const created = await createConsentedUser(admin, { email, password, email_confirm: true });
  expect(created.error).toBeNull();
  const adNumber = `E2E-${randomUUID().slice(0, 8)}`;
  const seeded = await admin.from("ad_reference").insert({ ad_number: adNumber, title: "Official title" }).select("id").single();
  expect(seeded.error).toBeNull();
  try {
    const user = createClient(env("TEST_SUPABASE_URL"), env("TEST_SUPABASE_ANON_KEY"), { auth: { persistSession: false } });
    expect((await user.auth.signInWithPassword({ email, password })).error).toBeNull();

    const insert = await user.from("ad_reference").insert({ ad_number: `${adNumber}-forged`, title: "Forged" });
    expect(insert.error).toBeTruthy();
    const update = await user.from("ad_reference").update({ title: "Forged" }).eq("id", seeded.data!.id).select("id");
    expect(update.error || (update.data ?? []).length === 0).toBeTruthy();
    const upsert = await user.from("ad_reference").upsert({ ad_number: adNumber, title: "Forged" }, { onConflict: "ad_number" });
    expect(upsert.error).toBeTruthy();

    const { data } = await admin.from("ad_reference").select("title").eq("id", seeded.data!.id).single();
    expect(data!.title).toBe("Official title");
    expect((await admin.from("ad_reference").select("id").eq("ad_number", `${adNumber}-forged`)).data).toEqual([]);
  } finally {
    await admin.from("ad_reference").delete().eq("id", seeded.data!.id);
    await admin.auth.admin.deleteUser(created.data.user!.id);
  }
});

// Plain Playwright test, not the CSP-asserting fixture: the page CSP has no
// connect-src for federalregister.gov, so the browser half of the search is
// refused and the candidates come from the server's FAA DRS search. That is
// the production behaviour this checks.
plainTest("Find ADs still tracks an AD with ad_reference writes revoked", async ({ page }) => {
  plainTest.setTimeout(150_000);
  const admin = createClient(env("TEST_SUPABASE_URL"), env("TEST_SUPABASE_SECRET_KEY"), { auth: { persistSession: false } });
  const { data: profile } = await admin.from("profile").select("id").eq("email", env("TEST_USER_EMAIL")).single();
  const id = randomUUID();
  expect((await admin.from("aircraft").insert({ id, owner_id: profile!.id, tail_number: `NAD${id.slice(0, 4).toUpperCase()}`, make: "Cessna", model: "172", engine_serials: [], prop_serials: [] })).error).toBeNull();
  try {
    await chooseDesign(page, "v2", `/aircraft/${id}/maintenance/ads/find`);
    const results = page.locator("table tbody tr button");
    const unreachable = page.getByText("Couldn't reach the Federal Register or FAA DRS");
    await expect(results.first().or(unreachable)).toBeVisible({ timeout: 90_000 });
    plainTest.skip(await unreachable.isVisible(), "FAA DRS was unreachable from the test server");
    const adNumber = (await results.first().innerText()).trim();
    await results.first().click();
    await page.getByRole("button", { name: "Track this AD" }).click();
    await expect(page.getByText(`AD ${adNumber} tracked.`)).toBeVisible();
    await expect.poll(async () =>
      (await admin.from("ad_compliance").select("id").eq("aircraft_id", id).eq("reference", adNumber).maybeSingle()).data,
    ).not.toBeNull();
  } finally {
    await admin.from("aircraft").delete().eq("id", id);
  }
});
