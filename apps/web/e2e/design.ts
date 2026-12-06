import { expect, type Page } from "@playwright/test";
import { webDesignLaunched } from "../src/lib/uiV2";

/**
 * Choose a design the way the app does (POST /api/ui), then open `next`. The choice is saved to the
 * signed-in user's profile; other test contexts keep the cached default from auth.setup, so they are unaffected.
 * GET /api/ui changes nothing any more, so a spec that still navigates to it silently stays in the old design.
 */
export async function chooseDesign(page: Page, design: "v1" | "v2", next: string) {
  const res = await page.request.post("/api/ui", { form: { design, next }, maxRedirects: 0 });
  expect(res.status(), "POST /api/ui").toBe(303);
  return page.goto(next);
}

/** The scheduled launch supersedes the pre-launch E2E server default (off unless explicitly on). */
export const defaultNewDesign = (now = Date.now()) => webDesignLaunched(now) || process.env.UI_V2_DEFAULT === "on";

/** Classic fallback has a cache-distinct ui=v1 URL; no unrelated query is accepted. */
export const designHome = (v2 = defaultNewDesign()) => (url: URL) =>
  url.pathname === (v2 ? "/hangar" : "/dashboard") && (url.search === "" || (!v2 && url.search === "?ui=v1"));
