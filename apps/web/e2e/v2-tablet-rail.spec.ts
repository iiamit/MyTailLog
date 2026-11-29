import { chooseDesign } from "./design";
import { test, expect as baseExpect } from "./fixtures";

const expect = baseExpect.configure({ timeout: 15_000 });

// WEB-19 / 03 §15: at 768-1023 the cover is the 72px IconRail. Each SectionTab is a 72 x 56 block with its icon and a
// 12px label, the plate shows the tail only, and the foot is icon buttons with tooltips. The screenshot at 800 px is
// attached for review; the assertions hold the layout.

test("new design: tablet width shows the 72px icon rail", async ({ page, scratch }, testInfo) => {
  await page.setViewportSize({ width: 800, height: 1000 });
  await chooseDesign(page, "v2", `${scratch.path}/status`);
  const rail = page.locator("aside.rail");
  await expect(rail).toBeVisible();
  await expect(page.getByRole("heading", { name: "Status" }).first()).toBeVisible();
  await testInfo.attach("tablet-800-status.png", { body: await page.screenshot(), contentType: "image/png" });

  expect((await rail.boundingBox())!.width, "72px rail").toBeCloseTo(72, 0);
  const tabs = rail.getByRole("navigation", { name: "Aircraft sections" }).getByRole("link");
  await expect(tabs).toHaveCount(6);
  for (const tab of await tabs.all()) {
    const box = (await tab.boundingBox())!;
    expect(box.width, "tab fills the rail").toBeCloseTo(72, 0);
    expect(box.height, "56px tab").toBeCloseTo(56, 0);
    await expect(tab.locator("svg").first(), "section icon").toBeVisible();
    // The label stays inside the 72px tab ("Maintenance" wraps rather than running into the board).
    const fit = await tab.locator("span").first().evaluate((el) => {
      const r = el.getBoundingClientRect();
      const t = el.closest("a")!.getBoundingClientRect();
      return { scroll: el.scrollWidth, client: el.clientWidth, inside: r.left >= t.left - 0.5 && r.right <= t.right + 0.5 };
    });
    expect(fit.scroll, "label does not overflow").toBeLessThanOrEqual(fit.client);
    expect(fit.inside, "label sits inside its tab").toBe(true);
  }
  // Tail only: the plate line and the tab lines are hidden; the names still carry them for screen readers.
  await expect(tabs.first()).toHaveAccessibleName(/^Status/);
  // The foot: icon buttons with tooltips and accessible names, at least 44px tall.
  const search = rail.getByRole("link", { name: "Search or ask" });
  await expect(search).toHaveAttribute("title", /Search or ask/);
  expect((await search.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // The board in this band: 12px padding, 24px title, the tail in the board head and the spine's label column hidden.
  const board = page.locator("main.board");
  expect(await board.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe("12px");
  expect(await page.locator("#board-title").evaluate((el) => getComputedStyle(el).fontSize)).toBe("24px");
  await expect(board.getByTestId("board-tail")).toBeVisible();
  await expect(page.locator(".spine .spine-label")).toBeHidden();
  // The board takes the rest of the width; nothing on the page scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("new design: 1024 shows the 184px rail and 1280 the 216px rail", async ({ page, scratch }) => {
  await chooseDesign(page, "v2", `${scratch.path}/status`);
  for (const [width, rail] of [[1024, 184], [1280, 216]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator("aside.rail")).toBeVisible();
    expect((await page.locator("aside.rail").boundingBox())!.width, `${width}`).toBeCloseTo(rail, 0);
    await expect(page.getByTestId("board-tail"), "the board-head tail is tablet only").toBeHidden();
    await expect(page.locator(".spine .spine-label")).toBeVisible();
  }
});
