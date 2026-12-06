import { test, expect } from "./fixtures";
import { createClient } from "@supabase/supabase-js";
import { chooseDesign } from "./design";

// Exercise the supported design explicitly, independent of the server default.
test.beforeEach(async ({ page }) => {
  await chooseDesign(page, "v2", "/hangar");
});

for (const width of [390, 1440]) {
  test(`AD Edit brings the populated editor into view and saves the selected record at ${width}px`, async ({ page, scratch }) => {
    const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!, {
      auth: { persistSession: false },
    });
    const { data: records, error } = await admin.from("ad_compliance").insert(
      Array.from({ length: 18 }, (_, i) => ({
        aircraft_id: scratch.id, kind: "ad", reference: `2020-${String(i + 1).padStart(2, "0")}-01`,
        title: `Inspection ${i + 1}`, status: "open", recurring: false,
      })),
    ).select("id,reference,title").order("reference");
    expect(error).toBeNull();
    const record = records!.at(-1)!;
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${scratch.path}/maintenance/ads`);
    const row = page.getByRole("row").filter({ hasText: record.reference });
    const editor = page.getByRole("region", { name: `Edit AD ${record.reference}`, exact: true });

    // The row selects the AD; its Edit link opens the populated editor on the right leaf.

    // Re-opening the same record must keep its identity and values.
    for (let attempt = 0; attempt < 2; attempt++) {
      await row.getByRole("link", { name: new RegExp(record.reference) }).click();
      await expect(page).toHaveURL((url) =>
        url.pathname === `${scratch.path}/maintenance/ads` &&
        url.searchParams.get("ad") === record.id && !url.searchParams.has("panel"));
      const edit = page.getByRole("link", { name: "Edit", exact: true });
      await expect(edit).toHaveAttribute("href", `${scratch.path}/maintenance/ads?ad=${record.id}&panel=edit#form-leaf-title`);
      await edit.click();
      await expect(page).toHaveURL((url) =>
        url.pathname === `${scratch.path}/maintenance/ads` &&
        url.searchParams.get("ad") === record.id && url.searchParams.get("panel") === "edit" &&
        url.hash === "#form-leaf-title");
      await expect(editor).toBeInViewport();
      await expect(editor.getByRole("heading")).toBeFocused();
      await expect.poll(async () => {
        const heading = await editor.getByRole("heading").boundingBox();
        const boardTitle = await page.getByRole("heading", { level: 1 }).boundingBox();
        return heading!.y - (boardTitle!.y + boardTitle!.height);
      }).toBeGreaterThanOrEqual(0);
      await expect(editor.getByRole("textbox", { name: "Number", exact: true })).toHaveValue(record.reference);
      await expect(editor.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(record.title!);
    }
    await editor.getByRole("link", { name: "Cancel", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(page).toHaveURL((url) =>
      url.pathname === `${scratch.path}/maintenance/ads` &&
      url.searchParams.get("ad") === record.id && !url.searchParams.has("panel"));
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await expect(page).toHaveURL((url) =>
      url.pathname === `${scratch.path}/maintenance/ads` &&
      url.searchParams.get("ad") === record.id && url.searchParams.get("panel") === "edit" &&
      url.hash === "#form-leaf-title");
    await editor.getByRole("textbox", { name: "Title", exact: true }).fill("Updated inspection");
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect.poll(async () => {
      const { data } = await admin.from("ad_compliance").select("title").eq("id", record.id).single();
      return data?.title;
    }).toBe("Updated inspection");
  });
}
