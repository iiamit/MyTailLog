import { designHome } from "./design";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { test, expect } from "./fixtures";

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";

test("signup requires an affirmative AI agreement before either email or social creation", async ({ browser }) => {
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    await page.goto("/login?mode=create");
    await expect(page.getByRole("button", { name: "Continue with Google" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Continue with Apple" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeDisabled();
    await expect(page.getByRole("link", { name: "Anthropic privacy policy" })).toBeVisible();
    await expect(page.getByRole("link", { name: "OpenAI privacy policy" })).toBeVisible();
    await page.getByRole("checkbox").check();
    await expect(page.getByRole("button", { name: "Continue with Google" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Continue with Apple" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeEnabled();
  } finally { await context.close(); }
});

test("new accounts cannot bypass signup completion; existing exempt accounts are uninterrupted", async ({ browser }) => {
  test.setTimeout(120_000);
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const email = `ai-permission-${randomUUID().slice(0, 8)}@e2e.invalid`;
  const password = randomUUID() + "A1!";
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  expect(error).toBeNull();
  const id = data.user!.id;
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    await page.goto("/login?next=%2Faccount%2Fsettings");
    await page.getByRole("button", { name: "Use a password" }).click();
    await page.locator("#email").fill(email); await page.locator("#password").fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Complete your signup" })).toBeVisible();
    for (const path of ["/developers", "/account/settings", "/transfer/invalid-test-token", "/hangar"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/ai-permission\?/);
    }
    const before = await context.request.get("/api/settings/ai-consent");
    expect(await before.json()).toMatchObject({ consented: false, exempt: false });
    await expect(page.getByRole("button", { name: "Agree and continue" })).toBeDisabled();
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Agree and continue" }).click();
    await expect(page).toHaveURL((url) => designHome(true)(url) || designHome(false)(url));
    expect(await (await context.request.get("/api/settings/ai-consent")).json()).toMatchObject({ consented: true, exempt: false });
    const { error: cleared } = await admin.from("ai_consent").delete().eq("user_id", id);
    expect(cleared).toBeNull();
    const { error: exempted } = await admin.from("ai_consent_exemption").insert({ user_id: id });
    expect(exempted).toBeNull();
    await page.goto("/account/settings");
    await expect(page.getByRole("heading", { name: /Settings|Your profile/ })).toBeVisible();
    expect(await (await context.request.get("/api/settings/ai-consent")).json()).toMatchObject({ consented: true, exempt: true });
  } finally { await context.close(); await admin.auth.admin.deleteUser(id); }
});
