import { createClient } from "@supabase/supabase-js";
import { chooseDesign } from "./design";
import type { Page } from "@playwright/test";
import sharp from "sharp";
import { test, expect, type ScratchAircraft } from "./fixtures";
import { describeShape, sameShapePairs, shapeMask, shapeOf, type Mask } from "./shape-mask";

// TST-08 / 00 §3.6 / 11 §8: status never rests on colour alone. With every colour removed (a grayscale
// filter) the four status marks still differ from one another in shape, not just in grey level
// (shape-mask.ts: a byte compare would pass four same dots in four hues), and each carries its word;
// with Windows High Contrast (forced colours) Status still shows every status word and Maintenance and
// the map render.
// With forced colours every mark keeps a visible shape (WEB-17, v2.css forced-colors block).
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

/** A grayscale PNG of one mark as the footprint of where the mark is, with brightness left out. */
async function maskOf(png: Buffer): Promise<Mask> {
  const { data, info } = await sharp(png).flatten({ background: "#ffffff" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  return shapeMask({ data: new Uint8Array(data.buffer, data.byteOffset, info.width * info.height), width: info.width, height: info.height });
}

/**
 * The StatusMark whose word is exactly `word` (02 §5.2: mark plus word), in the due table's State column.
 * The filter chips above the table carry compact marks too, so they are not the marks this check compares.
 */
const markFor = (page: Page, word: string) =>
  page.locator("table td span:has(> span[aria-hidden])").and(page.getByText(word, { exact: true })).first();

test("new design: status marks stay distinct without colour (grayscale)", async ({ page, scratch }, testInfo) => {
  test.setTimeout(120_000);
  await seedStatuses(scratch);
  await chooseDesign(page, "v2", `${scratch.path}/status`);
  const grayscale = () => page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" });
  const masks: Record<string, Mask> = {};
  for (const [word, filter] of [["Overdue", "all"], ["Due soon", "all"], ["No record", "no_record"], ["Current", "current"]] as const) {
    await page.goto(`${scratch.path}/status?filter=${filter}`);
    await grayscale();
    const mark = markFor(page, word);
    await expect(mark, `${word} has its word beside the mark`).toBeVisible();
    const png = await mark.locator(":scope > span[aria-hidden]").screenshot({ animations: "disabled" });
    await testInfo.attach(`grayscale-mark-${word.replace(/ /g, "-").toLowerCase()}.png`, { body: png, contentType: "image/png" });
    masks[word] = await maskOf(png);
    expect(masks[word].area, `${word} mark is visible without colour`).toBeGreaterThan(0);
  }
  const shapes = Object.entries(masks).map(([word, m]) => `${word}: ${describeShape(shapeOf(m))}`).join("; ");
  testInfo.annotations.push({ type: "mark-shapes", description: shapes });
  expect(sameShapePairs(masks), `Status marks with the same shape once colour is gone (${shapes})`).toEqual([]);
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
  await chooseDesign(page, "v2", `${scratch.path}/status`);
  const pages: [string, string[]][] = [
    ["status?filter=all", ["Overdue", "Due soon"]],
    ["status?filter=no_record", ["No record"]],
    ["status?filter=current", ["Current"]],
  ];
  for (const [route, words] of pages) {
    await page.goto(`${scratch.path}/${route}`);
    await expect(page.getByText("Application error")).toHaveCount(0);
    for (const word of words) {
      await expect(markFor(page, word), `${route}: ${word}`).toBeVisible();
      // WEB-17: the mark itself stays visible (a filled dot drawn by background alone vanishes under forced colours).
      const png = await markFor(page, word).locator(":scope > span[aria-hidden]").screenshot({ animations: "disabled" });
      await testInfo.attach(`forced-mark-${word.replace(/ /g, "-").toLowerCase()}.png`, { body: png, contentType: "image/png" });
      expect((await maskOf(png)).area, `${word} mark is visible in forced colours`).toBeGreaterThan(0);
    }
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
  // WEB-17: hollow map shapes (leaf-filled stops, current and due-soon rings, resolved squawk diamonds) stay hollow,
  // and the overdue ring stays solid, so filled versus hollow survives forced colours.
  const fills = await page.evaluate(() => {
    const probe = document.createElementNS("http://www.w3.org/2000/svg", "text");
    const host = document.querySelector('[data-ui="v2"] svg');
    if (!host) return null;
    host.appendChild(probe);
    const canvasText = getComputedStyle(probe).fill;
    probe.remove();
    const of = (sel: string) => [...document.querySelectorAll(sel)].map((el) => getComputedStyle(el).fill);
    return {
      canvasText,
      hollow: of('[data-ui="v2"] svg :is(circle, rect)[fill*="leaf"]'),
      solid: of('[data-ui="v2"] svg circle[fill*="alarm"]'),
    };
  });
  if (fills) {
    testInfo.annotations.push({ type: "forced-map-shapes", description: `${fills.hollow.length} hollow, ${fills.solid.length} solid` });
    for (const f of fills.hollow) expect(f, "a hollow map shape is not filled with CanvasText").not.toBe(fills.canvasText);
    for (const f of fills.solid) expect(f, "the overdue ring stays solid").toBe(fills.canvasText);
  }
  await testInfo.attach("forced-logbooks-map.png", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
});
