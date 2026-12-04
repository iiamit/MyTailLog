import { createConsentedUser } from "./consent";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";

// Reminders are on by default (07-flows F01 step 8): a new account that enrolls its first aircraft has due-date
// email reminders switched on, and setup shows the box checked. A fresh account, because the shared harness owner
// already has aircraft and a saved reminders choice.

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";

test("a new account has reminders on after enrolling its first aircraft", async ({ browser }) => {
  test.setTimeout(150_000);
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const email = `reminders-${randomUUID().slice(0, 8)}@e2e.invalid`;
  const password = randomUUID() + "A1!";
  const { data, error } = await createConsentedUser(admin, { email, password, email_confirm: true });
  expect(error).toBeNull();
  const userId = data.user!.id;
  const notifyDue = async () =>
    ((await admin.from("profile").select("preferences").eq("id", userId).single()).data?.preferences as { notify_due?: unknown } | null)?.notify_due;

  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    await page.goto("/login");
    await page.getByRole("button", { name: /^(?:Password|Use a password)$/ }).click();
    await page.locator("#email").fill(email);
    await page.locator("#password").fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(process.env.UI_V2_DEFAULT === "on" ? "**/hangar" : "**/dashboard");
    expect(await notifyDue(), "a new account has made no reminders choice").toBeUndefined();

    // Enroll the first aircraft through the add form; it goes straight on to setup.
    await chooseDesign(page, "v2", "/aircraft/new");
    const tail = `NR${randomUUID().slice(0, 4).toUpperCase()}`;
    await page.getByLabel("Tail number").fill(tail);
    // Leaving the field looks the tail up in the registry, and the note it adds moves the Add button down. Let
    // the lookup finish first, so the click lands on the button rather than where it was.
    await page.getByLabel("Tail number").press("Tab");
    await expect(page.getByText(/No FAA registration found|registry lookup failed|Found in the FAA aircraft registry/)).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: `Add ${tail}` }).click();
    await page.waitForURL(/\/aircraft\/[0-9a-f-]{36}\/setup$/, { timeout: 60_000 });

    await expect.poll(notifyDue, { timeout: 20_000 }).toBe(true);
    await expect(page.getByRole("checkbox", { name: /Email me before anything comes due/ })).toBeChecked();
  } finally {
    await context.close();
    // Aircraft rows reference the owner, so remove them before the account.
    await admin.from("aircraft").delete().eq("owner_id", userId);
    await admin.auth.admin.deleteUser(userId);
  }
});
