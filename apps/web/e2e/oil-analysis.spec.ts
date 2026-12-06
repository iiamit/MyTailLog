import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";
import { createClient } from "@supabase/supabase-js";
import { readFile } from "node:fs/promises";

test.beforeEach(async ({ page }) => {
  await chooseDesign(page, "v2", "/hangar");
});

// The real inbox retains the original, classifies and extracts it, then waits for human approval.
// Only this explicitly marked synthetic PDF selects the oil classification in the existing AI stub.
test("oil analysis: importing a report waits for approval, then persists and shows the sample", async ({ page, scratch }) => {
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const samples = async () => (await admin.from("oil_analysis_sample").select("sample_date,oil_hours,elements_ppm").eq("aircraft_id", scratch.id)).data;
  const bytes = Buffer.concat([await readFile("e2e/fixtures/blank.pdf"), Buffer.from("\n% MyTailLog E2E oil report\n")]);
  await page.goto(`${scratch.path}/oil`);
  await page.getByRole("link", { name: "Upload report", exact: true }).click();
  await page.getByLabel("PDFs or images, up to 25 MB each").setInputFiles({ name: "e2e-oil-report.pdf", mimeType: "application/pdf", buffer: bytes });
  await page.getByRole("button", { name: "Upload documents", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Original saved.");
  const review = page.getByRole("region", { name: "Review document", exact: true }).last();
  const original = review.getByRole("link", { name: /Open original/ });
  await expect(original).toBeVisible();
  expect(await (await page.request.get((await original.getAttribute("href"))!)).body()).toEqual(bytes);
  await review.getByRole("button", { name: "Read and suggest a destination", exact: true }).click();
  await expect(review.getByRole("radio", { name: "Oil analysis", exact: true })).toBeChecked();
  await expect(review.getByLabel("Sample date")).toHaveValue("2026-01-01");
  await expect(review.getByLabel("oil hours", { exact: true })).toHaveValue("25");
  expect(await samples(), "suggestions must not create samples before approval").toEqual([]);
  await review.getByRole("button", { name: "Approve and add", exact: true }).click();
  await expect.poll(samples).toEqual([expect.objectContaining({ sample_date: "2026-01-01", oil_hours: 25, elements_ppm: { iron: 30 } })]);
  await page.goto(`${scratch.path}/oil`);
  await expect(page.getByRole("link", { name: "Jan 1, 2026", exact: true })).toBeVisible();
});
