import { createClient } from "@supabase/supabase-js";
import type { Page } from "@playwright/test";
import { test, expect, type ScratchAircraft } from "./fixtures";

// TST-08 / 00 §3.6 / 11 §8: status never rests on colour alone. With every colour removed (a grayscale
// filter) the four status marks still differ from one another and each carries its word; with Windows
// High Contrast (forced colours) Status still shows every status word and Maintenance and the map render.
// Whether the marks themselves stay visible in forced colours is WEB-17's check.
// Full-page screenshots of each run are attached to the report for review.
const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

async function seedStatuses(scratch: ScratchAircraft) {
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const item = (kind: string, label: string, months: number, lastDone: string | null) => ({
    aircraft_id: scratch.id, kind, label, regulatory: true, interval_months: months, last_done_date: lastDone,
  });
  const { error } = await admin.from("maintenance_item").insert([
    item("annual", "Annual inspection", 12, day(-400)), // overdue
    item("elt", "ELT inspection", 12, day(-340)), // due soon (about 25 days left)
    item("pitot_static", "Pitot-static check", 24, day(-30)), // current
    item("transponder", "Transponder check", 24, null), // no record
  ]);
  expect(error).toBeNull();
}

/** The StatusMark whose word is exactly `word` (02 §5.2: mark plus word). */
const markFor = (page: Page, word: string) =>
  page.locator("span:has(> span[aria-hidden])").filter({ hasText: new RegExp(`^${word}$`) }).first();

test("new design: status marks stay distinct without colour (grayscale)", async ({ page, scratch }, testInfo) => {
  test.setTimeout(120_000);
  await seedStatuses(scratch);
  await page.goto(`/api/ui?design=v2&next=${encodeURIComponent(`${scratch.path}/status`)}`);
  const grayscale = () => page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" });
  const shots: Record<string, Buffer> = {};
  for (const [word, filter] of [["Overdue", "all"], ["Due soon", "all"], ["No record", "no_record"], ["Current", "current"]] as const) {
    await page.goto(`${scratch.path}/status?filter=${filter}`);
    await grayscale();
    const mark = markFor(page, word);
    await expect(mark, `${word} has its word beside the mark`).toBeVisible();
    shots[word] = await mark.locator(":scope > span[aria-hidden]").screenshot({ animations: "disabled" });
  }
  const words = Object.keys(shots);
  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j < words.length; j++) {
      expect(shots[words[i]].equals(shots[words[j]]), `${words[i]} and ${words[j]} marks look the same in grayscale`).toBe(false);
    }
  }
  for (const route of ["status", "maintenance/items", "logbooks/map"]) {
    await page.goto(`${scratch.path}/${route}`);
    await grayscale();
    await expect(page.getByText("Application error")).toHaveCount(0);
    await testInfo.attach(`grayscale-${route.replace(/\//g, "-")}.png`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  }
});

test("new design: every status word survives forced colours", async ({ page, scratch }, testInfo) => {
  test.setTimeout(120_000);
  await seedStatuses(scratch);
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto(`/api/ui?design=v2&next=${encodeURIComponent(`${scratch.path}/status`)}`);
  const pages: [string, string[]][] = [
    ["status?filter=all", ["Overdue", "Due soon"]],
    ["status?filter=no_record", ["No record"]],
    ["status?filter=current", ["Current"]],
  ];
  for (const [route, words] of pages) {
    await page.goto(`${scratch.path}/${route}`);
    await expect(page.getByText("Application error")).toHaveCount(0);
    for (const word of words) await expect(markFor(page, word), `${route}: ${word}`).toBeVisible();
    await testInfo.attach(`forced-${route.replace(/[/?=]/g, "-")}.png`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  }
  // Maintenance lists the rules (no status words there); every tracked item keeps its name.
  await page.goto(`${scratch.path}/maintenance/items`);
  await expect(page.getByText("Application error")).toHaveCount(0);
  for (const label of ["Annual inspection", "ELT inspection", "Pitot-static check", "Transponder check"]) {
    await expect(page.getByRole("link", { name: label, exact: true })).toBeVisible();
  }
  await testInfo.attach("forced-maintenance-items.png", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  await page.goto(`${scratch.path}/logbooks/map`);
  await expect(page.getByText("Application error")).toHaveCount(0);
  await expect(page.locator("aside.rail")).toBeVisible();
  await testInfo.attach("forced-logbooks-map.png", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
});
