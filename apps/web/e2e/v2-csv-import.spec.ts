import { createClient } from "@supabase/supabase-js";
import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";

// The CSV import wizard rebuilt under Account › Import (W-ACCOUNT-01), ported from csv-import.spec.ts with
// the column mapping stubbed (E2E_STUB_AI). Same fixture and the same checks: a quoted field holding commas, one
// holding a newline, a date column settled as month/day by 03/14 (so nothing is asked), and a row with an absurd
// tach that is skipped rather than imported as zero. The route's own refusals stay covered in csv-import.spec.ts.

const CSV = "e2e/fixtures/maintenance.csv";

test("new design: /import moves to Account › Import, and the wizard maps, previews and imports", async ({ page, scratch }) => {
  test.setTimeout(180_000);
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  await chooseDesign(page, "v2", `${scratch.path}/status`);

  const moved = await page.request.get(`${scratch.path}/import`, { maxRedirects: 0 });
  expect(moved.status(), "/import").toBe(307);
  expect(moved.headers()["cache-control"]).toBe("private, no-store");
  const destination = new URL(moved.headers().location, page.url());
  expect(destination.pathname).toBe("/account/data");
  expect(destination.searchParams.get("aircraft")).toBe(scratch.id);
  expect(destination.hash).toBe("#import");

  const wizard = `/account/data?aircraft=${scratch.id}`;
  const runOnce = async () => {
    // File
    await expect(page.getByRole("heading", { name: `Import a CSV into ${scratch.tail}` })).toBeVisible();
    await expect(page.getByRole("list", { name: "Import steps" }).locator('[aria-current="step"]')).toHaveText(/File/);
    await page.getByLabel("Logbook").selectOption({ label: "Airframe" });
    await page.getByLabel("CSV file").setInputFiles(CSV);
    await page.getByRole("button", { name: "Read the columns" }).click();

    // Columns: the proposed mapping, including the column it decided not to import.
    await expect(page.getByRole("combobox", { name: 'Import "Date" as' })).toHaveValue("entry_date", { timeout: 20_000 });
    await expect(page.getByRole("combobox", { name: 'Import "Squawk" as' })).toHaveValue("description");
    await expect(page.getByRole("combobox", { name: 'Import "Tach" as' })).toHaveValue("tach");
    await expect(page.getByRole("combobox", { name: 'Import "Invoice #" as' })).toHaveValue("ignore");
    await expect(page.getByText("maintenance.csv · 3 rows · 5 columns · comma-separated · into the Airframe logbook")).toBeVisible();
    // A day past the 12th settles the reading, so the owner is never asked, and is told why.
    await expect(page.getByText("Which way round are these dates?")).toHaveCount(0);
    await expect(page.getByText(/Dates read as month, day, year\. Settled by 03\/14\/2026/)).toBeVisible();

    // Create: the count before anything is written.
    await page.getByRole("button", { name: "Check what will be created" }).click();
    await expect(page.getByText("2 entries will be created")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("1 row can't be read and will be skipped")).toBeVisible();
    await page.getByRole("button", { name: /^Import 2 entries$/ }).click();
  };

  await page.goto(wizard);
  await runOnce();
  await expect(page.getByText("Imported 2 entries")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("link", { name: "Review them" })).toHaveAttribute("href", `${scratch.path}/logbooks/review`);
  await expect(page.getByRole("link", { name: "Check for duplicates" })).toHaveAttribute("href", `${scratch.path}/maintenance/records-check`);

  // A lost response makes an owner retry the same file. The retry must not create a second copy of either entry.
  await page.getByRole("button", { name: "Import another file" }).click();
  await runOnce();
  await expect(page.getByText("Imported 0 entries")).toBeVisible({ timeout: 60_000 });

  // Unconfirmed, scan-less entries: the commas and the embedded newline survived; the absurd tach row was skipped.
  const { data: rows } = await admin.from("log_entry").select("description,owner_confirmed,page_id").eq("aircraft_id", scratch.id);
  expect(rows?.length).toBe(2);
  expect(rows!.every((r) => r.owner_confirmed === false && r.page_id === null)).toBe(true);
  const text = rows!.map((r) => r.description);
  expect(text).toContain("Annual inspection: compression, plugs, filter");
  expect(text).toContain("Oil change\nand filter replacement");
  expect(text.some((v) => v?.includes("Mis-keyed tach reading"))).toBe(false);
});
