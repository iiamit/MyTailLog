import { test, expect as baseExpect } from "./fixtures";
import { createClient } from "@supabase/supabase-js";
import { chooseDesign } from "./design";
// The binder's loading.tsx changes the URL first and streams the board behind a skeleton, so the time the server takes
// now falls on the content checks after toHaveURL, not on the navigation. Give them the room the URL check has.
const expect = baseExpect.configure({ timeout: 15_000 });

// C6 (14-decisions.md): six items, this order. Log a flight and Add oil open the Log a flight dialog (W-ADD-01).
const actions = [
  { name: "Log a flight", dialog: "Log a flight" },
  { name: "Add oil", dialog: "Add oil" },
  { name: "Scan logbook pages", path: /\/logbooks\/add$/, heading: "Add pages", control: "choose files" },
  { name: "Report a squawk", path: /\/maintenance\/squawks\?panel=new$/, heading: "Report a squawk", control: "Report squawk" },
  { name: "Add a document", path: /\/documents\?panel=new$/, heading: "Add a document", control: "File" },
  { name: "Write a logbook entry", path: /\/logbooks\/entries\/new$/, heading: "Write an entry", control: "Work performed" },
] as const;

test("new design: every Add action opens its actual editor", async ({ page, scratch }) => {
  test.setTimeout(120_000);
  // Production defaults to v1. Exercise the opt-in cookie and public URLs, not internal /v2 URLs.
  const status = `${scratch.path}/status`;
  await chooseDesign(page, "v2", status);
  await expect(page.locator("aside.rail").getByRole("button", { name: /Add/ })).toBeVisible();

  await page.locator("aside.rail").getByRole("button", { name: /Add/ }).click();
  await expect(page.getByRole("menu", { name: `Add to ${scratch.tail}` }).getByRole("menuitem")).toHaveText([
    /^Log a flight/, /^Add oil/, /^Scan logbook pages/, /^Report a squawk/, /^Add a document/, /^Write a logbook entry/,
  ]);
  await page.keyboard.press("Escape");

  for (const action of actions) {
    await page.goto(status);
    await page.locator("aside.rail").getByRole("button", { name: /Add/ }).click();
    await page.getByRole("menu", { name: `Add to ${scratch.tail}` }).getByText(action.name, { exact: true }).click();
    if ("dialog" in action) {
      const dialog = page.getByRole("dialog", { name: action.dialog });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Save" })).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
      continue;
    }
    await expect(page).toHaveURL(action.path, { timeout: 15_000 });
    if (action.name === "Scan logbook pages") await expect(page.getByRole("region", { name: "Add pages" })).toBeVisible();
    else await expect(page.getByRole("heading", { name: action.heading, exact: true }).last()).toBeVisible();
    if (action.control === "File") await expect(page.locator('input[name="file"]')).toBeVisible();
    else if (action.control === "Work performed") await expect(page.getByLabel("Work performed")).toBeVisible();
    else if (action.control === "choose files") await expect(page.getByRole("button", { name: "choose files" })).toBeVisible();
    else await expect(page.getByRole("button", { name: action.control })).toBeVisible();
    // A pasted link and a reload must preserve the intended pane.
    await page.reload();
    if (action.name === "Scan logbook pages") await expect(page.getByRole("region", { name: "Add pages" })).toBeVisible();
    else await expect(page.getByRole("heading", { name: action.heading, exact: true }).last()).toBeVisible();
  }

  await page.goto(status);
  // Exercise the menu once so the keyboard check starts after hydration.
  await page.locator("aside.rail").getByRole("button", { name: /Add/ }).click();
  await expect(page.getByRole("menu", { name: `Add to ${scratch.tail}` })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: `Add to ${scratch.tail}` })).toBeHidden();
  await page.keyboard.press("n");
  await expect(page.getByRole("menu", { name: `Add to ${scratch.tail}` })).toBeVisible();
  await page.keyboard.press("o");
  await expect(page.getByRole("dialog", { name: "Add oil" })).toBeVisible();
});

test("new design: logging a flight moves Status without a reload", async ({ page, scratch }) => {
  test.setTimeout(90_000);
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const { error: re } = await admin.from("hours_reading").insert({ aircraft_id: scratch.id, reading_date: yesterday, tach: 1000, source: "manual" });
  if (re) throw new Error(re.message);
  const { error: me } = await admin.from("maintenance_item").insert({
    aircraft_id: scratch.id, kind: "oil_change", label: "Oil change", regulatory: false,
    interval_hours: 50, interval_months: null, last_done_date: yesterday, last_done_hours: 958, next_due_hours: 1008,
  });
  if (me) throw new Error(me.message);

  const status = `${scratch.path}/status`;
  await chooseDesign(page, "v2", status);
  const row = page.locator("tr", { hasText: "Oil change" }).first();
  await expect(row).toContainText("8.0 h");

  await page.locator("aside.rail").getByRole("button", { name: /Add/ }).click();
  await page.getByRole("menuitem", { name: /^Log a flight/ }).click();
  const dialog = page.getByRole("dialog", { name: "Log a flight" });
  await expect(dialog.getByText(/^Last 1000.0/)).toBeVisible();
  await dialog.getByLabel("Tach", { exact: true }).fill("1005");
  await expect(dialog.getByText("Oil change: 8.0 h away, now 3.0 h away")).toBeVisible();
  // A lower reading needs "Save anyway".
  await dialog.getByLabel("Tach", { exact: true }).fill("990");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("lower than the last reading");
  await dialog.getByLabel("Tach", { exact: true }).fill("1005");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "Saved. Oil change now 3.0 h away." })).toBeVisible();
  await expect(row).toContainText("3.0 h");
});
