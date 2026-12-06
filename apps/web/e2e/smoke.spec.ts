import { chooseDesign } from "./design";
import { test, expect } from "./fixtures";

// Phase 0 smoke: proves the whole chain — the test account logs in (auth.setup),
// lands on the dashboard, and sees the seeded demo aircraft shared to it. Also
// asserts no CSP violation on the dashboard (via the fixture guard).
test("dashboard shows the demo aircraft for the logged-in test account", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page.getByText("N734DM", { exact: true }).first()).toBeVisible();
});

test("help page renders every documented section without a CSP violation", async ({ page }) => {
  await page.goto("/help");
  for (const id of ["oil-analysis", "identification-pages", "document-inbox", "engine-history", "ownership-costs", "annual-packet", "expense-csv"]) {
    await expect(page.locator(`h3#${id}`)).toBeVisible();
  }
  const ids = await page.locator("main [id]").evaluateAll(nodes => nodes.map(node => node.id));
  expect(new Set(ids).size).toBe(ids.length);
  await expect(page.locator('a[download="mytaillog-expenses-template.csv"]')).toBeVisible();
});

// /whats-new renders CHANGELOG.md, which lives outside apps/web and is inlined at
// build time (next.config.mjs). If that inlining ever breaks, the page renders
// empty in production while still working in dev — so assert real content.
test("whats-new renders the changelog grouped by version", async ({ page }) => {
  await page.goto("/whats-new");
  // level 2 = the version heading; the changelog also has an "Earlier in
  // 2026.07" group heading, so an unscoped name match hits both.
  await expect(page.getByText("Release 2026.07", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Open API & integrations" })).toBeVisible();
  await expect(page.getByText("Security", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: /document inbox, annual packets, engine history and costs/i })).toBeVisible();
  for (const id of ["document-inbox", "annual-packet", "engine-history", "ownership-costs", "expense-csv", "identification-pages"]) {
    await expect(page.locator(`a[href="https://mytaillog.com/help#${id}"]`).first()).toBeVisible();
  }
});

test("maintenance summary renders every section for the demo aircraft", async ({ page, demoBase }) => {
  await chooseDesign(page, "v2", `${demoBase}/share/summary`);
  await expect(page.getByRole("heading", { name: /maintenance summary/i }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy as text" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Print or save PDF" })).toHaveAttribute("href", `/api${demoBase}/summary`);
  for (const section of [
    /inspections, items and recurring ADs/i,
    /open squawks/i,
    /^ADs \(/i,
    /installed equipment/i,
    /weight and balance/i,
  ]) {
    await expect(page.getByRole("heading", { name: section })).toBeVisible();
  }
});

// The marketing pages exist to be read by people who don't have an account —
// so the thing worth asserting is that they render with no session at all.
test.describe("public marketing pages", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  const PAGES = [
    ["/", /indexed and cited to the page/i],
    ["/faq", /questions before you sign up/i],
    ["/compare", /six ways to keep aircraft records/i],
    ["/developers/docs", /API documentation/i],
    ["/guides/digitize-aircraft-logbooks", /how to digitize aircraft logbooks/i],
    ["/guides/aircraft-maintenance-tracking", /aircraft maintenance tracking for owners/i],
    ["/guides/airworthiness-directive-tracking", /airworthiness directive tracking/i],
    ["/switch/myfbo", /coming from myfbo/i],
  ] as const;

  for (const [path, heading] of PAGES) {
    test(`${path} renders signed out`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    });
  }

  // The landing page's job is to make starting obvious and to route to the
  // other public pages — both were previously one small link each, so assert
  // them rather than just that the page rendered.
  test("landing page offers a way in and reaches the other marketing pages", async ({ page }) => {
    await page.goto("/");
    // Signed out: account creation is a primary CTA, not a buried "Sign in".
    await expect(page.getByRole("link", { name: /create a free account/i }).first()).toBeVisible();
    // GRO-10: the first-session promise, then the four PRODUCT.md pillars; newer screens are pointed at Help.
    await expect(page.getByRole("heading", { name: "See what's due before you scan decades of books", exact: true })).toBeVisible();
    for (const pillar of ["Cites the source page", "Free and open source", "The owner keeps the data", "Works in the hangar"]) {
      await expect(page.getByRole("heading", { name: pillar, exact: true })).toBeVisible();
    }
    await expect(page.getByRole("link", { name: "every screen is explained in Help" })).toHaveAttribute("href", "/help#owner-workspace");
    const badges = page.getByRole("group", { name: "Mobile apps" }).first();
    for (const [name, href] of [
      ["Download on the App Store", "https://apps.apple.com/us/app/mytaillog/id6795396758"],
      ["Get it on Google Play", "https://play.google.com/store/apps/details?id=com.mytaillog.app"],
    ]) {
      await expect(badges.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
      await expect.poll(() => badges.getByRole("img", { name, exact: true }).evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    }
    for (const href of ["/faq", "/compare", "/switch/myfbo", "/help", "/whats-new", "/developers/docs"]) {
      await expect(page.locator(`footer a[href="${href}"]`)).toBeVisible();
    }
    // The claim the page is built around, and the scope guardrail it must keep.
    await expect(page.getByText(/MIT licensed, no subscription/i)).toBeVisible();
    await expect(page.getByText(/paper logbooks are the legal record/i).first()).toBeVisible();
  });

  // No horizontal overflow at any width — a previous marketing page shipped a
  // table wider than its container and scrolled sideways at every viewport.
  for (const width of [1512, 1280, 1024, 768, 390, 320]) {
    test(`landing page does not scroll sideways at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1); // 1px of sub-pixel rounding slack
    });
  }
});
