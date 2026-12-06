import { test, expect } from "./fixtures";
import { createClient } from "@supabase/supabase-js";
import { chooseDesign } from "./design";

// Exercise the shipped squawk controls independently of the default design.
test.beforeEach(async ({ page }) => {
  await chooseDesign(page, "v2", "/hangar");
});

// Squawks (0043) full lifecycle through the UI: report → resolve → reopen.
// rls-isolation.spec.ts already proves the POLICY (a viewer may report but not
// resolve); this proves the FEATURE — that the controls are wired to the server
// actions and the status transitions actually land in the DB.
const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};

test("squawks: report one, resolve it, then reopen it", async ({ page, scratch }) => {
  const admin = createClient(env("TEST_SUPABASE_URL"), env("TEST_SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false },
  });
  const description = "E2E: #2 radio intermittent on transmit";

  const status = async () => {
    const { data } = await admin
      .from("squawk")
      .select("status, severity, resolved_at")
      .eq("aircraft_id", scratch.id)
      .eq("description", description)
      .maybeSingle();
    return data;
  };

  await page.goto(`${scratch.path}/maintenance/squawks?panel=new`);
  await expect(page.getByRole("heading", { name: "Report a squawk", exact: true })).toBeVisible();

  // --- Report ---------------------------------------------------------------
  await page.getByLabel("What's wrong?", { exact: true }).fill(description);
  await page.getByRole("radiogroup", { name: "Severity" }).getByText("Ground", { exact: true }).click();
  await page.getByRole("button", { name: "Report squawk" }).click();

  await expect.poll(status, { timeout: 15_000 }).toMatchObject({ status: "open", severity: "high" });
  // It renders in the open list with its severity chip.
  await expect(page.getByRole("heading", { name: description })).toBeVisible();

  // --- Resolve --------------------------------------------------------------
  await page.getByRole("link", { name: "Resolve with an entry" }).click();
  await page.getByLabel("What was done").fill("Radio connection repaired and tested.");
  await page.getByRole("button", { name: "Resolve", exact: true }).click();
  await expect.poll(async () => (await status())?.status, { timeout: 15_000 }).toBe("resolved");
  expect((await status())?.resolved_at, "resolving stamps resolved_at").toBeTruthy();

  // --- Reopen ---------------------------------------------------------------
  await page.getByRole("button", { name: "Reopen" }).first().click();
  await expect.poll(async () => (await status())?.status, { timeout: 15_000 }).toBe("open");
  expect((await status())?.resolved_at, "reopening clears resolved_at").toBeNull();
});
