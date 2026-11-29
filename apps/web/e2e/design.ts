import { expect, type Page } from "@playwright/test";

/**
 * Choose a design the way the app does (POST /api/ui, WEB-08), then open `next`. The choice is saved to the
 * signed-in user's profile; other test contexts keep the cached default from auth.setup, so they are unaffected.
 * GET /api/ui changes nothing any more, so a spec that still navigates to it silently stays in the old design.
 */
export async function chooseDesign(page: Page, design: "v1" | "v2", next: string) {
  const res = await page.request.post("/api/ui", { form: { design, next }, maxRedirects: 0 });
  expect(res.status(), "POST /api/ui").toBe(303);
  return page.goto(next);
}
