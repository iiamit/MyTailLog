import { randomUUID } from "node:crypto";
import { chooseDesign } from "./design";
import { LEAF_COLOR } from "../src/lib/uiV2";
import type { Page } from "@playwright/test";
import { test, expect as baseExpect } from "./fixtures";
// The shared TEST project can be slow under load and these boards stream in behind loading.tsx skeletons, so waits
// on rendered content get more room than the 5 s default.
const expect = baseExpect.configure({ timeout: 15_000 });


// WEB-01: the new design has its own root layout. Its focus order starts at "Skip to the board", its 404 is drawn in
// the new design, and it loads none of the current design's fonts. e2e runs with UI_V2_DEFAULT=off, so every test
// opts in through POST /api/ui (chooseDesign) first.

const optIn = (page: Page, next: string) => chooseDesign(page, "v2", next);

test("new design: the first Tab lands on Skip to the board, inside an aircraft and in the hangar", async ({ page, scratch }) => {
  test.setTimeout(60_000);
  for (const path of [`${scratch.path}/status`, "/hangar"]) {
    await test.step(path, async () => {
      await optIn(page, path);
      await expect(page.locator("main").first()).toBeVisible();
      await page.locator("body").focus();
      await page.keyboard.press("Tab");
      await expect(page.locator(":focus")).toHaveText("Skip to the board");
      // Nothing from the current design's chrome renders underneath.
      await expect(page.locator(".app-header")).toHaveCount(0);
    });
  }
});

test("new design: a missing entry renders the new-design Not found inside the binder", async ({ page, scratch }) => {
  test.setTimeout(60_000);
  await optIn(page, `${scratch.path}/status`);
  // No status assertion: the binder's loading.tsx streams the response, so Next sends notFound() from inside it with
  // a 200 and a noindex robots tag. What the owner sees is what this checks.
  await page.goto(`${scratch.path}/logbooks/entries/${randomUUID()}`);
  await expect(page.locator("html")).toHaveAttribute("data-ui", "v2");
  await expect(page.getByRole("heading", { level: 1, name: "Not found" })).toBeVisible();
  await expect(page.getByText("There is nothing at this address, or you don't have access to it.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to the hangar" })).toBeVisible();
  await expect(page.getByRole("link", { name: `Go to ${scratch.tail}` })).toHaveAttribute("href", `${scratch.path}/status`);
  await expect(page.locator("aside.rail"), "the rail stays usable").toBeVisible();
  await expect(page.locator(".app-header")).toHaveCount(0);
});

test("new design: an aircraft this account can't open renders the new-design Not found", async ({ page, scratch }) => {
  test.setTimeout(60_000);
  await optIn(page, `${scratch.path}/status`);
  await page.goto(`/aircraft/${randomUUID()}/status`);
  await expect(page.locator("html")).toHaveAttribute("data-ui", "v2");
  await expect(page.getByRole("heading", { level: 1, name: "Not found" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to the hangar" })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Go to N/ })).toHaveCount(0);
});

test("new design: an address no screen serves renders the new-design Not found, not the public 404", async ({ page, scratch }) => {
  test.setTimeout(60_000);
  await optIn(page, `${scratch.path}/status`);
  // A typo inside the aircraft: the binder's Not found, with the rail and the way back to this aircraft.
  await page.goto(`${scratch.path}/no-such-section`);
  await expect(page.locator("html")).toHaveAttribute("data-ui", "v2");
  await expect(page.getByRole("heading", { level: 1, name: "Not found" })).toBeVisible();
  await expect(page.getByRole("link", { name: `Go to ${scratch.tail}` })).toHaveAttribute("href", `${scratch.path}/status`);
  await expect(page.locator("aside.rail"), "the rail stays usable").toBeVisible();
  await expect(page.locator(".app-header")).toHaveCount(0);
  // Deeper under a section the new design serves.
  await page.goto(`${scratch.path}/status/no-such-thing`);
  await expect(page.getByRole("heading", { level: 1, name: "Not found" })).toBeVisible();
  await expect(page.locator("aside.rail")).toBeVisible();
  // Under the account: the new design's Not found outside the binder.
  await page.goto("/account/no-such-page");
  await expect(page.locator("html")).toHaveAttribute("data-ui", "v2");
  await expect(page.getByRole("heading", { level: 1, name: "Not found" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to the hangar" })).toBeVisible();
  await expect(page.locator(".app-header")).toHaveCount(0);
});

test("new design: an aircraft's address answers with a real 307 to its Status board", async ({ page, scratch }) => {
  test.setTimeout(60_000);
  await optIn(page, `${scratch.path}/status`);
  for (const [from, to] of [["", "/status"], ["/logbooks", "/logbooks/map"], ["/maintenance", "/maintenance/items"]]) {
    const res = await page.request.get(`${scratch.path}${from}`, { maxRedirects: 0 });
    expect(res.status(), `${from || "/"} redirects in the proxy, not inside a streamed page`).toBe(307);
    expect(new URL(res.headers().location, "http://x").pathname).toBe(`${scratch.path}${to}`);
  }
});

/** Font files a page asks for: requests made while it loads, plus any <link rel=preload as=font>. */
async function fontsOf(page: Page, open: () => Promise<unknown>): Promise<Set<string>> {
  const seen = new Set<string>();
  const onRequest = (r: { url(): string; resourceType(): string }) => {
    if (r.resourceType() === "font" || /\.(woff2?|ttf|otf)(\?|$)/.test(r.url())) seen.add(new URL(r.url()).pathname);
  };
  page.on("request", onRequest);
  await open();
  await page.waitForLoadState("networkidle");
  page.off("request", onRequest);
  for (const href of await page.locator('link[rel="preload"][as="font"]').evaluateAll((ls) => ls.map((l) => (l as HTMLLinkElement).href))) {
    seen.add(new URL(href).pathname);
  }
  return seen;
}

test("new design: only the subset UI fonts load on a new-design page, and no dark class or cockpit theme-color", async ({ page, scratch }) => {
  test.setTimeout(60_000);
  const v2 = await fontsOf(page, () => optIn(page, `${scratch.path}/status`));
  await expect(page.locator("aside.rail")).toBeVisible();
  expect(v2.size, "the UI font is actually loaded").toBeGreaterThan(0);
  // The retired shell used Instrument Sans and Space Grotesk TTF files. V2 ships only Latin WOFF2 cuts.
  expect([...v2].every((font) => /\.woff2$/.test(font)), "no legacy TTF faces are fetched").toBe(true);
  expect(await page.locator("aside.rail").evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/franklin/i);

  await expect(page.locator("html")).not.toHaveClass(/(^|\s)dark(\s|$)/);
  await expect(page.locator('meta[name="theme-color"][media="(prefers-color-scheme: light)"]')).toHaveAttribute("content", LEAF_COLOR.light);
  await expect(page.locator('meta[name="theme-color"][media="(prefers-color-scheme: dark)"]')).toHaveAttribute("content", LEAF_COLOR.dark);
});
