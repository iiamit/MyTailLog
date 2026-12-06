import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { test, expect } from "./fixtures";

// GRO-05: "Track these for your aircraft" on an AD model page carries the make and model through account creation into
// Add an aircraft. A fresh account follows the page's own link (signed out), signs in on the page it opens, and lands
// on the add form with Make and Model filled. The account is made with the admin API so no confirmation email is
// needed; the link, the login `next` hand-off and the form are the app's own.

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";
// The href the Cessna 172N page renders for a signed-out reader (adPageTrackHref, unit-tested in test/ad-leads.test.ts).
const TRACK_HREF = "/login?mode=create&ref=ad-page&next=%2Faircraft%2Fnew%3Fmake%3DCessna%26model%3D172N";

test("signing up from an AD page pre-fills the make and model", async ({ browser }) => {
  test.setTimeout(120_000);
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const email = `ad-page-${randomUUID().slice(0, 8)}@e2e.invalid`;
  const password = randomUUID() + "A1!";
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  expect(error).toBeNull();

  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    await page.goto(TRACK_HREF);
    await expect(page.getByRole("heading", { name: "Create your free account" })).toBeVisible();
    // The account exists already, so sign in from the same page; `next` is what the link carries either way.
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("button", { name: "Use a password" }).click();
    await page.locator("#email").fill(email);
    await page.locator("#password").fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).last().click();

    await expect(page.getByRole("heading", { name: "Complete your signup" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Agree and continue" })).toBeDisabled();
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Agree and continue" }).click();

    // A new account opens whichever design is the default for new accounts: /aircraft/new or /aircraft/enroll.
    await page.waitForURL((url) => /^\/aircraft\/(?:new|enroll)$/.test(url.pathname) && url.searchParams.get("make") === "Cessna" && url.searchParams.get("model") === "172N", { timeout: 30_000 });
    const query = new URL(page.url()).searchParams;
    expect(Object.fromEntries(query)).toEqual({ make: "Cessna", model: "172N", ...(query.has("ui") ? { ui: "v1" } : {}) });
    await expect(page.locator('input[name="make"]')).toHaveValue("Cessna");
    await expect(page.locator('input[name="model"]')).toHaveValue("172N");
    await expect(page.getByText("From the AD list").first()).toBeVisible();
  } finally {
    await context.close();
    await admin.auth.admin.deleteUser(data.user!.id);
  }
});
