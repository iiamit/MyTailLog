import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import type { Browser, Page } from "@playwright/test";
import { test, expect } from "./fixtures";

// The design choice is saved in profile.preferences, so it follows the owner to another browser; the
// cookie is only a cache. A fresh account keeps this run's harness profile out of it. The suite runs with
// UI_V2_DEFAULT=off and no UI_V2_NEW_ACCOUNTS_SINCE, so the server default for everyone is the current design.

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const fresh = (browser: Browser) => browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByRole("button", { name: /^(?:Password|Use a password)$/ }).click();
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("the design choice follows the owner to a second browser", async ({ browser }) => {
  test.setTimeout(120_000);
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const email = `design-${randomUUID().slice(0, 8)}@e2e.invalid`;
  const password = randomUUID() + "A1!";
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  expect(error).toBeNull();
  const userId = data.user!.id;
  const savedDesign = async () =>
    ((await admin.from("profile").select("preferences").eq("id", userId).single()).data?.preferences as { ui_design?: string } | null)?.ui_design;

  const first = await fresh(browser);
  const second = await fresh(browser);
  const third = await fresh(browser);
  try {
    // First browser: the default (current design), and a GET can no longer change it.
    const a = await first.newPage();
    await signIn(a, email, password);
    await a.waitForURL("**/dashboard");
    const get = await a.request.get("/api/ui?design=v2&next=%2Fhangar", { maxRedirects: 0 });
    expect(get.status(), "GET /api/ui changes nothing").toBe(405);
    await a.goto("/dashboard");
    await expect(a).toHaveURL(/\/dashboard$/);

    // The opt-in on the v1 dashboard is a POST that saves the choice.
    await a.getByRole("button", { name: "Try the new design" }).click();
    await a.waitForURL("**/hangar");
    await expect.poll(savedDesign).toBe("v2");

    // Second browser, no cookies: the saved choice arrives with the first request.
    const b = await second.newPage();
    await signIn(b, email, password);
    await b.waitForURL("**/hangar");
    await expect(b.locator("html")).toHaveAttribute("data-ui", "v2");
    await expect(b.getByRole("heading", { level: 1 })).toBeVisible();

    // Switch back there, and the third browser opens the current design.
    await b.goto("/account/settings");
    await b.locator("#accessibility").getByRole("button", { name: "Switch back to the current design" }).click();
    await b.waitForURL("**/dashboard");
    await expect.poll(savedDesign).toBe("v1");

    const c = await third.newPage();
    await signIn(c, email, password);
    await c.waitForURL("**/dashboard");
    await c.goto("/hangar");
    await expect(c, "a v1 owner is sent from new-only URLs to the current page").toHaveURL(/\/dashboard$/);
  } finally {
    await Promise.all([first.close(), second.close(), third.close()]);
    await admin.auth.admin.deleteUser(userId);
  }
});
