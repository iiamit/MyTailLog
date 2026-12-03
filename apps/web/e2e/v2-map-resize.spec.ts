import { createClient } from "@supabase/supabase-js";
import { chooseDesign } from "./design";
import { test, expect } from "./fixtures";

test("map drawings stay finite when initially hidden and after hide/show resizing", async ({ page, scratch }) => {
  test.setTimeout(90_000);
  const db = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const done = new Date(Date.now() - 100 * 864e5).toISOString().slice(0, 10);
  expect((await db.from("maintenance_item").insert({
    aircraft_id: scratch.id, kind: "annual", label: "Resize annual", regulatory: true,
    interval_months: 12, last_done_date: done,
  })).error).toBeNull();

  await page.setViewportSize({ width: 390, height: 844 });
  await chooseDesign(page, "v2", `${scratch.path}/logbooks/map`);
  // The desktop spine mounts while CSS-hidden on phones, before any positive measurement.
  const spine = page.locator('.spine [role="group"]');
  const map = page.getByRole("group", { name: /^Route map of / });
  await expect(spine).toBeAttached();
  await expect(spine).toBeHidden();
  await expect(map).toBeVisible();

  const finiteDrawings = async () => {
    // Let ResizeObserver and the resulting React update settle, including hidden views.
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(await page.locator("main.board svg").evaluateAll((svgs) =>
      svgs.flatMap((svg) => [svg, ...svg.querySelectorAll("*")].flatMap((element) =>
        [...element.attributes].filter((attribute) => /\b(?:Infinity|NaN)\b/.test(attribute.value))
          .map((attribute) => `${element.tagName}.${attribute.name}=${attribute.value}`))),
    ), "hidden and visible SVG attributes contain finite geometry").toEqual([]);
  };
  await finiteDrawings();

  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(spine).toBeVisible();
    await expect(map).toBeVisible();
    await finiteDrawings();
    for (const drawing of [spine, map]) {
      await drawing.evaluate((element) => { element.style.display = "none"; });
      await expect(drawing).toBeHidden();
      await finiteDrawings();
      await drawing.evaluate((element) => { element.style.removeProperty("display"); });
      await expect(drawing).toBeVisible();
      await finiteDrawings();
      expect((await drawing.boundingBox())!.width).toBeGreaterThan(0);
    }
  }
});
