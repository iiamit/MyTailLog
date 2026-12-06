import { createClient } from "@supabase/supabase-js";
import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";

// One signed-in viewer session exercises the demo's complete read surface. The shared fixture also rejects CSP errors.
test("read-only demo: every V2 board renders for a viewer", async ({ page, demoBase }) => {
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const { data: actor } = await admin.from("profile").select("id").eq("email", process.env.TEST_USER_EMAIL!).single();
  const { data: aircraft } = await admin.from("aircraft").select("owner_id").eq("id", demoBase.split("/")[2]).single();
  const { data: access } = await admin.from("aircraft_share").select("role").eq("aircraft_id", demoBase.split("/")[2]).eq("invited_email", process.env.TEST_USER_EMAIL!).single();
  expect(aircraft?.owner_id).not.toBe(actor?.id);
  expect(access?.role).toBe("viewer");
  await chooseDesign(page, "v2", `${demoBase}/status`);
  const boards = [
    ["status", "Status"], ["logbooks/map", "Logbooks"], ["ask", "Search or ask"],
    ["maintenance/items", "Maintenance"], ["maintenance/ads", "Maintenance"],
    ["equipment", "Aircraft"], ["weight-balance", "Aircraft"], ["oil", "Aircraft"],
    ["maintenance/records-check", "Maintenance"], ["share/dossier", "Share"],
  ];
  for (const [route, heading] of boards) {
    await test.step(route, async () => {
      const response = await page.goto(`${demoBase}/${route}`);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible();
      await expect(page.locator("aside.rail")).toContainText("N734DM");
      await expect(page.getByText("Application error")).toHaveCount(0);
    });
  }
});
