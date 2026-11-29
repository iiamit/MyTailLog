import { randomUUID } from "node:crypto";
import { chooseDesign } from "./design";
import { createClient } from "@supabase/supabase-js";
import { test, expect as baseExpect, type ScratchAircraft } from "./fixtures";
// The shared TEST project can be slow under load and these boards stream in behind loading.tsx skeletons, so waits
// on rendered content get more room than the 5 s default.
const expect = baseExpect.configure({ timeout: 15_000 });


// WEB-03: the source page is reachable at every width (03 §15). From 768 to 1279 a PageCite (or "Show page") opens the
// SourceMat as a Drawer whose open state the browser remembers; below 768 it pushes a full-screen page view with
// "Back to {screen}". e2e runs with UI_V2_DEFAULT=off, so each test opts in through POST /api/ui (chooseDesign).

const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==", "base64");

/** An overdue oil change whose last completion cites a stored logbook page, so its Status row carries a PageCite. */
async function seedCitedItem(scratch: ScratchAircraft) {
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const { data: book, error: bookError } = await admin.from("logbook").select("id").eq("aircraft_id", scratch.id).eq("type", "airframe").single();
  expect(bookError).toBeNull();
  const pageId = randomUUID();
  const storagePath = `${scratch.id}/drawer-check.png`;
  const { error: uploadError } = await admin.storage.from("logbook-pages").upload(storagePath, pixel, { contentType: "image/png" });
  expect(uploadError).toBeNull();
  const { error: pageError } = await admin.from("page").insert({
    id: pageId, aircraft_id: scratch.id, logbook_id: book!.id, storage_path: storagePath, page_sequence: 1,
    review_status: "confirmed", extraction_status: "extracted",
  });
  expect(pageError).toBeNull();
  const { data: entry, error: entryError } = await admin.from("log_entry").insert({
    aircraft_id: scratch.id, logbook_id: book!.id, page_id: pageId,
    entry_date: "2026-06-01", description: "Oil and filter changed", owner_confirmed: true,
  }).select("id").single();
  expect(entryError).toBeNull();
  const { data: item, error: itemError } = await admin.from("maintenance_item").insert({
    aircraft_id: scratch.id, kind: "oil_change", label: "Oil change", regulatory: false,
    interval_hours: 50, last_done_date: "2026-06-01", last_done_hours: 900, meter: "hobbs",
  }).select("id").single();
  expect(itemError).toBeNull();
  const { error: completionError } = await admin.from("item_completion").insert({
    aircraft_id: scratch.id, maintenance_item_id: item!.id, log_entry_id: entry!.id,
    done_date: "2026-06-01", done_hours: 900, meter: "hobbs", source: "owner_link",
  });
  expect(completionError).toBeNull();
  // 984.9 on the hobbs puts the 50-hour oil change overdue, so its row is in the first group on Status.
  const { error: readingError } = await admin.from("hours_reading").insert({
    aircraft_id: scratch.id, reading_date: "2026-09-29", hobbs: 984.9, tach: 4172.9, source: "manual",
  });
  expect(readingError).toBeNull();
  return { pageId, cleanup: () => admin.storage.from("logbook-pages").remove([storagePath]) };
}

const openStatus = (page: import("@playwright/test").Page, scratch: ScratchAircraft) =>
  chooseDesign(page, "v2", `${scratch.path}/status`);

for (const width of [800, 1024]) {
  test.describe(`new design at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("a PageCite on Status opens the page in the Drawer, which the browser remembers", async ({ page, scratch }) => {
      test.setTimeout(60_000);
      // Reduced motion: the Drawer appears without its slide, so nothing is measured mid-transition.
      await page.emulateMedia({ reducedMotion: "reduce" });
      const { pageId, cleanup } = await seedCitedItem(scratch);
      try {
        await openStatus(page, scratch);
        const mat = page.locator("#source-mat");
        const scan = mat.locator(`img[src="/api/page/${pageId}/image"]`);
        await expect(page.locator("aside.rail")).toBeVisible();
        await expect(mat).toBeAttached();
        await expect(mat, "closed by default below 1280").toBeHidden();

        const cite = page.getByRole("button", { name: / logbook, page \S+$/ }).first();
        await cite.click();
        await expect(mat).toBeVisible();
        await expect(mat).toHaveAttribute("data-drawer", "open");
        await expect(scan).toBeVisible();
        await expect.poll(() => scan.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
        const close = mat.getByRole("button", { name: "Close the page" });
        await expect(close, "opening moves focus to Close").toBeFocused();
        const box = (await mat.boundingBox())!;
        expect(box.width).toBeLessThanOrEqual(Math.min(560, width * 0.92) + 1);
        expect(box.x + box.width).toBeGreaterThanOrEqual(width - 1);

        // Open state persists per browser (localStorage).
        expect(await page.evaluate(() => localStorage.getItem("mtl_source_drawer"))).toBe("open");
        await page.reload();
        await expect(mat).toHaveAttribute("data-drawer", "open");
        await expect(scan).toBeVisible();

        // Escape closes and remembers that too; "Show page" opens it again.
        await page.keyboard.press("Escape");
        await expect(mat).toBeHidden();
        expect(await page.evaluate(() => localStorage.getItem("mtl_source_drawer"))).toBe("closed");
        const show = page.getByRole("button", { name: "Show page" });
        await expect(show).toHaveAttribute("aria-expanded", "false");
        await show.click();
        await expect(scan).toBeVisible();
        await expect(show).toHaveAttribute("aria-expanded", "true");
        await close.click();
        await expect(mat).toBeHidden();
        await expect(show, "focus returns to what opened it").toBeFocused();
      } finally {
        await cleanup();
      }
    });
  });
}

test.describe("new design at 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a PageCite on Status pushes a full-screen page view with Back to the screen", async ({ page, scratch }) => {
    test.setTimeout(60_000);
    // Reduced motion: the Drawer appears without its slide, so nothing is measured mid-transition.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { pageId, cleanup } = await seedCitedItem(scratch);
    try {
      await openStatus(page, scratch);
      const mat = page.locator("#source-mat");
      const scan = mat.locator(`img[src="/api/page/${pageId}/image"]`);
      await expect(mat).toBeAttached();
      await expect(mat).toBeHidden();

      const cite = page.getByRole("button", { name: / logbook, page \S+$/ }).first();
      const citeBox = (await cite.boundingBox())!;
      expect(citeBox.height, "a PageCite is a 44px target on the phone").toBeGreaterThanOrEqual(44);
      expect(citeBox.width).toBeGreaterThanOrEqual(44);
      await cite.click();
      const view = page.getByRole("dialog", { name: / logbook, page / });
      await expect(view).toBeVisible();
      await expect(scan).toBeVisible();
      const box = (await view.boundingBox())!;
      expect(box.x).toBeLessThanOrEqual(1);
      expect(box.width).toBeGreaterThanOrEqual(389);
      expect(box.height).toBeGreaterThanOrEqual(843);

      const back = view.getByRole("button", { name: /^Back to / });
      await expect(back).toBeFocused();
      await back.click();
      await expect(mat).toBeHidden();
      await expect(cite, "focus returns to the PageCite").toBeFocused();
      // The phone view is never remembered: a reload starts on the board.
      await page.reload();
      await expect(mat).toBeHidden();
    } finally {
      await cleanup();
    }
  });
});

const openHours = (page: import("@playwright/test").Page, scratch: ScratchAircraft) =>
  chooseDesign(page, "v2", `${scratch.path}/hours`);

/** The seeded oil change's cite in the Hours board's "Oil changes" table: a link that selects the page (?sel=). */
const hoursCite = (page: import("@playwright/test").Page) => page.locator("main.board a.page-cite").filter({ hasText: /p\. 1$/ }).first();

test.describe("new design at 1024px, Hours", () => {
  test.use({ viewport: { width: 1024, height: 900 } });

  test("a cite link opens the Drawer below the spine, and Escape in a confirm dialog leaves it open", async ({ page, scratch }) => {
    test.setTimeout(60_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { pageId, cleanup } = await seedCitedItem(scratch);
    try {
      await openHours(page, scratch);
      const mat = page.locator("#source-mat");
      await expect(page.locator("aside.rail")).toBeVisible();
      await expect(mat, "closed by default below 1280").toBeHidden();

      const cite = hoursCite(page);
      await cite.click();
      await expect(page).toHaveURL((url) => url.searchParams.get("sel") === pageId);
      await expect(mat).toHaveAttribute("data-drawer", "open");
      await expect(mat.locator(`img[src="/api/page/${pageId}/image"]`)).toBeVisible();
      await expect(mat.getByRole("button", { name: "Close the page" })).toBeFocused();

      // Full height below the spine, capped at half the board (03 §15), and "Show page" stays in reach.
      const box = (await mat.boundingBox())!;
      const head = (await page.locator("main.board .board-head").boundingBox())!;
      const spine = await page.locator("main.board .spine").boundingBox();
      expect(box.y, "the Drawer starts below the board head and spine").toBeGreaterThanOrEqual(Math.max(head.y + head.height, spine ? spine.y + spine.height : 0) - 1);
      expect(box.y + box.height).toBeGreaterThanOrEqual(899);
      expect(box.width, "capped at half the board").toBeLessThanOrEqual((1024 - 184) / 2 + 1);
      const show = page.getByRole("button", { name: "Show page" });
      await expect(show).toHaveAttribute("aria-expanded", "true");
      const showOnTop = await show.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
      expect(showOnTop, "the Drawer does not cover Show page").toBe(true);

      // A ConfirmSubmit on the board: Escape closes the confirm dialog, not the Drawer behind it.
      const remove = page.getByRole("button", { name: "Remove", exact: true }).first();
      await remove.focus();
      await page.keyboard.press("Enter");
      const confirm = page.getByRole("dialog", { name: "Remove" });
      await expect(confirm).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(confirm).toBeHidden();
      await expect(mat).toHaveAttribute("data-drawer", "open");
      await expect(mat).toBeVisible();
      expect(await page.evaluate(() => localStorage.getItem("mtl_source_drawer"))).toBe("open");

      // Escape from inside the Drawer still closes it.
      await mat.getByRole("button", { name: "Close the page" }).focus();
      await page.keyboard.press("Escape");
      await expect(mat).toBeHidden();
    } finally {
      await cleanup();
    }
  });
});

test.describe("new design at 390px, Hours", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a cite link pushes the full-screen page view", async ({ page, scratch }) => {
    test.setTimeout(60_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { pageId, cleanup } = await seedCitedItem(scratch);
    try {
      await openHours(page, scratch);
      const mat = page.locator("#source-mat");
      await expect(mat).toBeHidden();
      const cite = hoursCite(page);
      await cite.scrollIntoViewIfNeeded();
      const citeBox = (await cite.boundingBox())!;
      expect(citeBox.height, "a cite is a 44px target on the phone").toBeGreaterThanOrEqual(44);
      await cite.click();
      const view = page.getByRole("dialog", { name: /p\. 1/ });
      await expect(view).toBeVisible();
      await expect(page).toHaveURL((url) => url.searchParams.get("sel") === pageId);
      await expect(view.locator(`img[src="/api/page/${pageId}/image"]`)).toBeVisible();
      const box = (await view.boundingBox())!;
      expect(box.x).toBeLessThanOrEqual(1);
      expect(box.width).toBeGreaterThanOrEqual(389);
      const back = view.getByRole("button", { name: /^Back to / });
      await expect(back).toBeFocused();
      await back.click();
      await expect(mat).toBeHidden();
    } finally {
      await cleanup();
    }
  });
});
