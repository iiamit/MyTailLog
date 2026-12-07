import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";

test("first-page setup resumes saved work without requiring current hours or duplicating a page", async ({ page, scratch }, testInfo) => {
  test.setTimeout(180_000);
  const db = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const { data: book, error: be } = await db.from("logbook").select("id").eq("aircraft_id", scratch.id).eq("type", "airframe").single();
  expect(be).toBeNull();
  const guide = page.getByRole("region", { name: "Start with one maintenance page" });
  await chooseDesign(page, "v2", `${scratch.path}/setup`);
  await expect(guide.getByRole("link", { name: "Photograph one page", exact: true })).toHaveAttribute("href", `${scratch.path}/logbooks/add?book=airframe&capture=1`);
  await expect(page.getByRole("link", { name: "Skip for now" })).toBeVisible();

  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const [width, height] of [[390, 844], [844, 390], [1024, 768]] as const) {
      await page.setViewportSize({ width, height });
      const button = guide.getByRole("link", { name: "Photograph one page", exact: true });
      await button.scrollIntoViewIfNeeded();
      const bounds = await button.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1);
      expect(bounds!.height).toBeGreaterThanOrEqual(48);
      await testInfo.attach(`first-page-${colorScheme}-${width}`, { body: await page.screenshot(), contentType: "image/png" });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await guide.getByRole("link", { name: "Photograph one page", exact: true }).click();
  await page.waitForURL(`**${scratch.path}/logbooks/add?book=airframe&capture=1`);

  const pageId = randomUUID();
  expect((await db.from("page").insert({ id: pageId, aircraft_id: scratch.id, logbook_id: book!.id, storage_path: `${scratch.id}/first-page-fixture.jpg`, page_sequence: 1, extraction_status: "waiting_allowance" })).error).toBeNull();
  await page.goto(`${scratch.path}/setup`);
  await expect(guide.getByText(/waiting for reading allowance/)).toBeVisible();
  await expect(guide.getByRole("link", { name: "Check your page", exact: true })).toHaveAttribute("href", `${scratch.path}/logbooks/pages?vol=${book!.id}&page=${pageId}`);

  expect((await db.from("page").update({ extraction_status: "failed", extraction_error: "Synthetic reading error" }).eq("id", pageId)).error).toBeNull();
  await page.reload();
  await expect(guide.getByRole("link", { name: "Open your saved page", exact: true })).toBeVisible();
  await expect(guide.getByText(/do not upload a duplicate/)).toBeVisible();

  // Reading a cover is useful, but it is not the first reviewed maintenance entry.
  expect((await db.from("page").update({ extraction_status: "extracted", content_kinds: ["identity"] }).eq("id", pageId)).error).toBeNull();
  await page.reload();
  await expect(guide.getByRole("link", { name: "Photograph one page", exact: true })).toBeVisible();

  expect((await db.from("page").update({ content_kinds: [] }).eq("id", pageId)).error).toBeNull();
  const { data: entry, error: ee } = await db.from("log_entry").insert({ aircraft_id: scratch.id, logbook_id: book!.id, page_id: pageId, entry_date: "2026-07-14", description: "Annual inspection", owner_confirmed: false }).select("id").single();
  expect(ee).toBeNull();
  await page.reload();
  const review = guide.getByRole("link", { name: "Review your first entry", exact: true });
  await expect(review).toHaveAttribute("href", `${scratch.path}/logbooks/review/${pageId}`);
  await page.route(`**/api/page/${pageId}/image**`, (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1100"><rect width="800" height="1100" fill="white"/><text x="60" y="150" font-size="28">Synthetic annual inspection, July 14 2026</text></svg>' }));
  await review.click();
  await page.waitForURL(`**${scratch.path}/logbooks/review/${pageId}`);
  await expect(page.getByText("Annual inspection", { exact: true }).first()).toBeVisible();

  expect((await db.from("log_entry").update({ owner_confirmed: true }).eq("id", entry!.id)).error).toBeNull();
  await page.goto(`${scratch.path}/setup`);
  await expect(page.getByRole("region", { name: "Your first entry is reviewed" }).getByRole("link", { name: "See your entry on the map" })).toHaveAttribute("href", `${scratch.path}/logbooks/map?stop=${entry!.id}`);
  const { count: hours } = await db.from("hours_reading").select("id", { count: "exact", head: true }).eq("aircraft_id", scratch.id);
  expect(hours ?? 0).toBe(0);
});
