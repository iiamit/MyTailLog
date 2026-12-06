import { test, expect } from "./fixtures";
import { createClient } from "@supabase/supabase-js";
import { chooseDesign } from "./design";

// Exercise the supported design explicitly, independent of the server default.
test.beforeEach(async ({ page }) => {
  await chooseDesign(page, "v2", "/hangar");
});

// Maintenance write journey: seeding the standard Part 91 items through the UI
// creates the forecast rows (exercises the seedStandardItems server action).
const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};

test("maintenance: seeding standard Part 91 items creates the forecast rows", async ({ page, scratch }) => {
  const admin = createClient(env("TEST_SUPABASE_URL"), env("TEST_SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false },
  });

  // Fresh scratch aircraft → no items yet.
  const before = await admin.from("maintenance_item").select("id").eq("aircraft_id", scratch.id);
  expect(before.data?.length ?? 0).toBe(0);

  await page.goto(`${scratch.path}/maintenance/items`);
  await page.getByRole("button", { name: "Add the standard Part 91 items" }).click();

  await expect
    .poll(async () => {
      const { data } = await admin.from("maintenance_item").select("id").eq("aircraft_id", scratch.id);
      return data?.length ?? 0;
    }, { timeout: 15000 })
    .toBeGreaterThan(0);
});

test("oil completion records the chosen Hobbs reading instead of comparing it with Tach", async ({ page, scratch }) => {
  const admin = createClient(env("TEST_SUPABASE_URL"), env("TEST_SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false },
  });
  await admin.from("aircraft").update({ enrollment_tach: 4000 }).eq("id", scratch.id);
  const { data: item, error } = await admin.from("maintenance_item").insert({
    aircraft_id: scratch.id, kind: "oil_change", label: "Oil change",
    regulatory: false, interval_hours: 50,
  }).select("id").single();
  expect(error).toBeNull();

  await page.goto(`${scratch.path}/maintenance/items`);
  const itemRow = page.getByRole("row").filter({ hasText: "Oil change" });
  await itemRow.getByRole("link", { name: "Edit", exact: true }).click();
  const rule = page.getByRole("region", { name: "Oil change", exact: true });
  await rule.getByRole("radio", { name: "Hobbs", exact: true }).check();
  await rule.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Item saved.");
  await itemRow.getByRole("link", { name: "Open its history", exact: true }).click();
  await page.getByRole("link", { name: "Mark done", exact: true }).click();
  const completion = page.getByRole("region", { name: "Mark Oil change done", exact: true });
  await completion.getByRole("spinbutton", { name: /^Hobbs/ }).fill("900");
  await completion.getByRole("button", { name: "Mark done", exact: true }).click();

  await expect.poll(async () => {
    const { data } = await admin.from("maintenance_item").select("meter,last_done_hours,next_due_hours").eq("id", item!.id).single();
    return data;
  }).toMatchObject({ meter: "hobbs", last_done_hours: 900, next_due_hours: 950 });
  await expect.poll(async () => {
    const { data } = await admin.from("hours_reading").select("hobbs").eq("aircraft_id", scratch.id).eq("source", "manual").single();
    return data?.hobbs;
  }).toBe(900);
  await expect(page.getByText(/50\.0 h left/)).toBeVisible();
});

test("two MyFlightBook flights on one date show the later Hobbs reading", async ({ page, scratch }) => {
  const admin = createClient(env("TEST_SUPABASE_URL"), env("TEST_SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false },
  });
  const { error } = await admin.from("hours_reading").insert([
    { aircraft_id: scratch.id, reading_date: "2026-09-28", hobbs: 982.7, source: "myflightbook", external_ref: "1000", updated_at: "2026-09-28T12:00:00Z" },
    { aircraft_id: scratch.id, reading_date: "2026-09-29", hobbs: 983.8, source: "myflightbook", external_ref: "1001", updated_at: "2026-09-29T12:00:00Z" },
    { aircraft_id: scratch.id, reading_date: "2026-09-29", hobbs: 984.9, source: "myflightbook", external_ref: "1002", updated_at: "2026-09-29T16:00:00Z" },
  ]);
  expect(error).toBeNull();

  await page.goto(`${scratch.path}/hours`);
  const currentHobbs = page.getByRole("term").filter({ hasText: /^Hobbs$/ }).locator("..");
  await expect(currentHobbs).toContainText("984.9");
  await expect(currentHobbs).toContainText("Sep 29, 2026");
  await expect(currentHobbs).toContainText("MyFlightBook");
});
