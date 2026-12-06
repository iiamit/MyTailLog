import { defaultNewDesign, designHome } from "./design";
import { createConsentedUser } from "./consent";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import type { Browser, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { classicDesignAvailable } from "../src/lib/uiV2";

// The design choice is saved in profile.preferences, so it follows the owner to another browser; the
// cookie is only a cache. A fresh account keeps this run's harness profile out of it. The e2e workflow runs the
// suite twice: UI_V2_DEFAULT=off (the PR gate, the current design by default) and UI_V2_DEFAULT=on (the nightly
// cut-over leg, the new design by default). The scheduled December launch supersedes those defaults; January
// retires classic. Before retirement, switching both ways must persist; afterward, an old POST must stay in v2.
const V2_DEFAULT = defaultNewDesign();

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const fresh = (browser: Browser) => browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByRole("button", { name: /^(?:Password|Use a password)$/ }).click();
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** "Try the new design" on the v1 dashboard: a form button posting to /api/ui, never a link. */
async function tryNew(page: Page) {
  await page.goto("/dashboard");
  const button = page.getByRole("button", { name: "Try the new design" });
  await expect(button.locator("xpath=ancestor::form[1]")).toHaveAttribute("method", /post/i);
  await button.click();
  await page.waitForURL("**/hangar");
}

/** "Switch back to the earlier design" in the new design's Settings: a POST form as well. */
async function switchBack(page: Page) {
  await page.goto("/account/settings");
  await page.locator("#accessibility").getByRole("button", { name: "Switch back to the earlier design" }).click();
  await page.waitForURL(designHome(false));
}

test("the design choice follows the owner to a second browser", async ({ browser }) => {
  test.setTimeout(120_000);
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const email = `design-${randomUUID().slice(0, 8)}@e2e.invalid`;
  const password = randomUUID() + "A1!";
  const { data, error } = await createConsentedUser(admin, { email, password, email_confirm: true });
  expect(error).toBeNull();
  const userId = data.user!.id;
  const savedDesign = async () =>
    ((await admin.from("profile").select("preferences").eq("id", userId).single()).data?.preferences as { ui_design?: string } | null)?.ui_design;

  const first = await fresh(browser);
  const second = await fresh(browser);
  const third = await fresh(browser);
  try {
    // First browser: the default, and a GET can no longer change it.
    const a = await first.newPage();
    await signIn(a, email, password);
    await a.waitForURL(designHome(V2_DEFAULT));
    const get = await a.request.get(`/api/ui?design=${V2_DEFAULT ? "v1" : "v2"}&next=%2Fdashboard`, { maxRedirects: 0 });
    expect(get.status(), "GET /api/ui changes nothing").toBe(405);
    await a.goto("/hangar");
    await expect(a, "the GET left the default in place").toHaveURL(designHome(V2_DEFAULT));

    if (!classicDesignAvailable()) {
      await a.goto("/account/settings");
      await expect(a.getByRole("button", { name: "Switch back to the earlier design" })).toHaveCount(0);
      const rejectedClassic = await a.request.post("/api/ui", {
        form: { design: "v1", next: "/dashboard?ui=v1" }, maxRedirects: 0,
      });
      expect(rejectedClassic.status()).toBe(303);
      const destination = new URL(rejectedClassic.headers().location!, baseURL);
      expect(destination.pathname).toBe("/dashboard");
      expect(destination.search).toBe("");
      await expect.poll(savedDesign).toBe("v2");
      await a.goto(destination.href);
      await expect(a).toHaveURL(designHome(true));
      await expect(a.locator("html")).toHaveAttribute("data-ui", "v2");
      const b = await second.newPage();
      await signIn(b, email, password);
      await b.waitForURL(designHome(true));
      await expect(b.locator("html")).toHaveAttribute("data-ui", "v2");
      return;
    }

    if (V2_DEFAULT) {
      // Switch back is a POST from Settings that saves the choice; another browser then opens the current design.
      await switchBack(a);
      await expect.poll(savedDesign).toBe("v1");
      const b = await second.newPage();
      await signIn(b, email, password);
      await b.waitForURL(designHome(false));
      await expect(b.locator("html")).not.toHaveAttribute("data-ui", "v2");
      // Opting in again there is a POST too, and the third browser follows it.
      await tryNew(b);
      await expect.poll(savedDesign).toBe("v2");
      const c = await third.newPage();
      await signIn(c, email, password);
      await c.waitForURL("**/hangar");
      await expect(c.locator("html")).toHaveAttribute("data-ui", "v2");
      return;
    }

    // The opt-in on the v1 dashboard is a POST that saves the choice.
    await tryNew(a);
    await expect.poll(savedDesign).toBe("v2");

    // Second browser, no cookies: the saved choice arrives with the first request.
    const b = await second.newPage();
    await signIn(b, email, password);
    await b.waitForURL("**/hangar");
    await expect(b.locator("html")).toHaveAttribute("data-ui", "v2");
    await expect(b.getByRole("heading", { level: 1 })).toBeVisible();

    // Switch back there, and the third browser opens the current design.
    await switchBack(b);
    await expect.poll(savedDesign).toBe("v1");

    const c = await third.newPage();
    await signIn(c, email, password);
    await c.waitForURL(designHome(false));
    await c.goto("/hangar");
    await expect(c, "a v1 owner is sent from new-only URLs to the current page").toHaveURL(designHome(false));
  } finally {
    await Promise.all([first.close(), second.close(), third.close()]);
    await admin.auth.admin.deleteUser(userId);
  }
});
