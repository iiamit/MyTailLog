import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";

import { accountRoutes, aircraftRoutes } from "./v2-route-list";

test("new design: every aircraft screen renders for an owner", async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await chooseDesign(page, "v2", `${scratch.path}/status`);
  for (const route of aircraftRoutes) {
    await test.step(route, async () => {
      const response = await page.goto(`${scratch.path}/${route}`);
      expect(response?.status(), route).toBeLessThan(400);
      await expect(page.locator("aside.rail"), route).toBeVisible();
      await expect(page.getByText("Application error")).toHaveCount(0);
    });
  }
});

test("new design: account and hangar screens render", async ({ page }) => {
  test.setTimeout(90_000);
  await chooseDesign(page, "v2", "/hangar");
  const index = await page.request.get("/account", { maxRedirects: 0 });
  expect(index.status()).toBe(307);
  expect(new URL(index.headers()["location"], index.url()).pathname).toBe("/account/settings");
  for (const route of accountRoutes) {
    await test.step(route, async () => {
      const response = await page.goto(`/${route}`);
      expect(response?.status(), route).toBeLessThan(400);
      await expect(page.getByText("Application error")).toHaveCount(0);
      await expect(page.locator("main")).toBeVisible();
    });
  }
});
