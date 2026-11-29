import { test, expect } from "./fixtures";

// GRO-06: /sample-room works for a visitor with no account. Once the owner has run scripts/seed-sample-room.ts on a
// project it lands on the N734DM record room; before that it falls back to the product tour. Either way it is a
// working page, never an error or a sign-in wall.
test("the sample record room link works without an account", async ({ browser }) => {
  const anon = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await anon.newPage();
  const res = await page.goto("/sample-room");
  expect(res?.status()).toBe(200);
  const url = new URL(page.url());
  expect(url.pathname === "/demo" || url.pathname.startsWith("/r/"), `landed on ${url.pathname}`).toBeTruthy();
  if (url.pathname.startsWith("/r/")) await expect(page.getByText("N734DM").first()).toBeVisible();
  else await expect(page.getByRole("link", { name: /sample record room for N734DM/ })).toBeVisible();
  await anon.close();
});
