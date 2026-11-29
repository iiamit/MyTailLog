import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { chooseDesign } from "./design";
import { test, expect as baseExpect, type ScratchAircraft } from "./fixtures";

// The shared TEST project can be slow; boards stream in behind loading.tsx skeletons.
const expect = baseExpect.configure({ timeout: 15_000 });

// Loop 3 board work on Status: WEB-04 (line ahead at measured width), WEB-10 (Spine keyboard group), WEB-15 (the
// owner's "in the shop" override and its panel) and WEB-18 (the mat's ScanViewer with the entry lit, zoom to 600%).

const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);
const admin = () => createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==", "base64");

/** A meter reading, so the aircraft is past setup (09 §3.6 needs an annual and a meter) and Status uses its normal layout. */
async function seedMeter(scratch: ScratchAircraft) {
  expect((await admin().from("aircraft").update({ enrollment_tach: 4000 }).eq("id", scratch.id)).error).toBeNull();
}

async function seedItems(scratch: ScratchAircraft) {
  await seedMeter(scratch);
  const item = (kind: string, label: string, months: number, lastDone: string) => ({
    aircraft_id: scratch.id, kind, label, regulatory: true, interval_months: months, last_done_date: lastDone,
  });
  const { error } = await admin().from("maintenance_item").insert([
    item("annual", "Annual inspection", 12, day(-200)),
    item("elt", "ELT inspection", 12, day(-300)),
    item("transponder", "Transponder check", 24, day(-500)),
    item("pitot_static", "Pitot-static check", 24, day(-650)),
  ]);
  expect(error).toBeNull();
}

/** A confirmed airframe entry three years back, so the Spine's life starts before today and arrows have room. */
async function seedHistory(scratch: ScratchAircraft) {
  const db = admin();
  const { data: book } = await db.from("logbook").select("id").eq("aircraft_id", scratch.id).eq("type", "airframe").single();
  expect((await db.from("log_entry").insert({
    aircraft_id: scratch.id, logbook_id: book!.id, entry_date: day(-3 * 365), description: "Oil and filter changed", owner_confirmed: true,
  })).error).toBeNull();
}

/** An item whose last completion is an entry with a field box on a stored page, so the mat lights it. */
async function seedLitItem(scratch: ScratchAircraft) {
  await seedMeter(scratch);
  const db = admin();
  const { data: book } = await db.from("logbook").select("id").eq("aircraft_id", scratch.id).eq("type", "airframe").single();
  const pageId = randomUUID();
  const storagePath = `${scratch.id}/board-check.png`;
  expect((await db.storage.from("logbook-pages").upload(storagePath, pixel, { contentType: "image/png" })).error).toBeNull();
  expect((await db.from("page").insert({
    id: pageId, aircraft_id: scratch.id, logbook_id: book!.id, storage_path: storagePath, page_sequence: 1,
    review_status: "confirmed", extraction_status: "extracted",
  })).error).toBeNull();
  const { data: entry } = await db.from("log_entry").insert({
    aircraft_id: scratch.id, logbook_id: book!.id, page_id: pageId, entry_date: day(-100), description: "Annual inspection",
    owner_confirmed: true, field_boxes: { description: { x: 0.1, y: 0.2, w: 0.6, h: 0.08 } },
  }).select("id").single();
  const { data: item } = await db.from("maintenance_item").insert({
    aircraft_id: scratch.id, kind: "annual", label: "Annual inspection", regulatory: true, interval_months: 12, last_done_date: day(-100),
  }).select("id").single();
  expect((await db.from("item_completion").insert({
    aircraft_id: scratch.id, maintenance_item_id: item!.id, log_entry_id: entry!.id, done_date: day(-100), source: "owner_link",
  })).error).toBeNull();
  return { pageId, cleanup: () => db.storage.from("logbook-pages").remove([storagePath]) };
}

for (const width of [1024, 1280, 1440]) {
  test(`line ahead labels are at least 12px and targets at least 24px at ${width}px (WEB-04)`, async ({ page, scratch }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 900 });
    await seedItems(scratch);
    await chooseDesign(page, "v2", `${scratch.path}/status`);
    const fig = page.locator("figure[data-la-width]");
    await expect(fig).toBeVisible();
    // Laid out at its measured width: one viewBox unit per CSS pixel.
    await expect.poll(async () => fig.evaluate((f) => {
      const svg = f.querySelector("svg")!;
      return Math.abs(svg.getBoundingClientRect().width - svg.viewBox.baseVal.width);
    })).toBeLessThan(2);
    const sizes = await fig.evaluate((f) => {
      const svg = f.querySelector("svg")!;
      const k = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
      return {
        labels: f.dataset.laLabels,
        ringLabels: [...f.querySelectorAll("text[data-la-ring-label]")].map((t) => parseFloat(getComputedStyle(t).fontSize) * k),
        text: [...f.querySelectorAll("text")].map((t) => parseFloat(getComputedStyle(t).fontSize) * k),
        hits: [...f.querySelectorAll("[data-hit]")].map((h) => {
          const r = h.getBoundingClientRect();
          return Math.min(r.width, r.height);
        }),
      };
    });
    // 04 sizes the left leaf at about 667px from 1280 up, so ring labels must be drawn there; only 1024 may drop them.
    if (width >= 1280) expect(sizes.labels, "ring labels drawn at this width").toBe("on");
    if (sizes.labels === "on") {
      expect(sizes.ringLabels.length, "at least one ring label measured").toBeGreaterThan(0);
      for (const px of sizes.ringLabels) expect(px, "rendered ring label size").toBeGreaterThanOrEqual(12);
    }
    for (const px of sizes.text) expect(px, "rendered label size").toBeGreaterThanOrEqual(12);
    expect(sizes.hits.length).toBeGreaterThan(0);
    for (const px of sizes.hits) expect(px, "hit target").toBeGreaterThanOrEqual(23.5);
    if (sizes.labels === "off") await expect(page.getByText("Names and dates are in the list below.")).toBeVisible();
    // One tab stop for the whole drawing.
    expect(await fig.locator('[data-la-stop][tabindex="0"]').count()).toBe(1);
  });
}

test("the Spine is one keyboard group: arrows move a dated cursor, Enter opens the map there (WEB-10)", async ({ page, scratch }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedItems(scratch);
  await seedHistory(scratch);
  await chooseDesign(page, "v2", `${scratch.path}/status`);
  const spine = page.getByRole("group", { name: /^Life of / });
  await expect(spine).toBeVisible();
  await expect(page.locator("[data-spine-loading], [data-spine-missing]")).toHaveCount(0);
  await spine.focus();
  await page.keyboard.press("ArrowLeft"); // onto today
  await page.keyboard.press("ArrowLeft"); // a year back
  const cursor = page.locator("[data-spine-cursor]");
  await expect(cursor).not.toHaveAttribute("data-spine-cursor", "");
  const at = await cursor.getAttribute("data-spine-cursor");
  expect(at! < day(0)).toBe(true);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/logbooks\/map\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}/);
});

test("setting \"in the shop\" changes the Status layout, and clearing it restores it (WEB-15)", async ({ page, scratch }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedItems(scratch);
  await chooseDesign(page, "v2", `${scratch.path}/status`);
  const panel = page.locator('[data-situation-panel="in_shop"]');
  await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
  await expect(panel).toHaveCount(0);
  await page.locator("[data-situation-menu] summary").click();
  await page.getByRole("button", { name: "It's in the shop" }).click();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("heading", { name: "While it's in the shop" })).toBeVisible();
  await panel.getByRole("button", { name: "Not in the shop any more" }).click();
  await expect(panel).toHaveCount(0);
});

test("the Status mat lights the entry and zooms to 600% (WEB-18)", async ({ page, scratch }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { cleanup } = await seedLitItem(scratch);
  try {
    await chooseDesign(page, "v2", `${scratch.path}/status`);
    // A lone annual done 100 days ago is all clear, whose panel holds the right leaf until a row is chosen.
    await expect(page.locator('[data-situation-panel="all_clear"]')).toBeVisible();
    // j chooses a row (W-STATUS-01 Interactions); with one row it stays on the annual.
    await page.locator("body").press("j");
    await expect(page.locator('[data-situation-panel="all_clear"]')).toHaveCount(0);
    const mat = page.locator("#source-mat");
    await expect(mat.locator('[data-lit="entry"]')).toBeVisible();
    const zoomIn = mat.getByRole("button", { name: "Zoom in" });
    for (let i = 0; i < 10 && (await zoomIn.isEnabled()); i++) await zoomIn.click();
    await expect(mat.locator("[data-zoom-level]")).toHaveText("600%");
    await mat.getByRole("button", { name: "Enhance faded ink" }).click();
    await expect(mat.getByRole("button", { name: "Enhance faded ink" })).toHaveAttribute("aria-pressed", "true");
  } finally {
    await cleanup();
  }
});
