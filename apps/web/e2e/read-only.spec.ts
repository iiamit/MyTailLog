import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";

// Keep these original-design controls covered when the server default changes.
test.beforeEach(async ({ page }) => {
  await chooseDesign(page, "v1", "/dashboard");
});

// Phase 1: every documented read-only page renders on the demo aircraft (as a
// viewer), with its correct h1 and — via the fixture guard — no CSP violation.
// Catches page crashes, broken routes, RLS/read regressions, and CSP-blocked
// resources across the whole read surface. Deliberately asserts the stable
// heading, not demo data (which would be brittle).
const PAGES: { path: string; heading: string }[] = [
  { path: "/status", heading: "Status" },
  { path: "/timeline", heading: "Logbook timeline" },
  { path: "/ask", heading: "Ask your logbook" },
  { path: "/maintenance", heading: "Maintenance forecast" },
  { path: "/compliance", heading: "AD / SB compliance" },
  { path: "/equipment", heading: "Installed equipment" },
  { path: "/weight-balance", heading: "Weight & balance" },
  { path: "/oil-analysis", heading: "Oil & engine trends" },
  { path: "/audit", heading: "Records gap audit" },
  { path: "/prebuy", heading: "Pre-buy dossier" },
];

for (const p of PAGES) {
  test(`read-only ${p.path} renders its heading (no CSP violation)`, async ({ page, demoBase }) => {
    await page.goto(`${demoBase}${p.path}`);
    await expect(page.getByRole("heading", { level: 1, name: p.heading })).toBeVisible();
  });
}

test("read-only aircraft overview shows the demo tail", async ({ page, demoBase }) => {
  await page.goto(demoBase);
  await expect(page.getByText("N734DM").first()).toBeVisible();
});

// (The Ask input + a stubbed answer are covered in ask.spec.ts — the test env
// sets a dummy ANTHROPIC_API_KEY so the UI renders, plus E2E_STUB_AI.)
