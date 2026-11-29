import { createClient } from "@supabase/supabase-js";
import { test, expect as baseExpect } from "./fixtures";
import { chooseDesign } from "./design";

const expect = baseExpect.configure({ timeout: 20_000 });

// WEB-12 (phase 2 exit): an owner confirms 100 entries on the review desk without touching the mouse. Ten read pages
// of ten entries each; Shift+Enter confirms a page and opens the next waiting one, `a` accepts a field the desk asks
// about. Keys are ignored while a dialog is open.
test("new design: 100 entries confirmed on the review desk with the keyboard only", async ({ page, scratch }) => {
  test.setTimeout(600_000);
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const { data: book, error: be } = await admin.from("logbook").select("id").eq("aircraft_id", scratch.id).eq("type", "airframe").single();
  if (be || !book) throw new Error(be?.message ?? "no airframe book");
  const { data: pages, error: pe } = await admin.from("page").insert(Array.from({ length: 10 }, (_, i) => ({
    aircraft_id: scratch.id, logbook_id: book.id, storage_path: `${scratch.id}/e2e/desk-${i + 1}.jpg`,
    page_sequence: i + 1, extraction_status: "extracted",
  }))).select("id, page_sequence").order("page_sequence");
  if (pe || !pages) throw new Error(pe?.message ?? "pages");
  const rows = pages.flatMap((pg, p) => Array.from({ length: 10 }, (_, i) => {
    const n = p * 10 + i;
    const d = new Date(Date.UTC(2010, 0, 1) + n * 20 * 86_400_000).toISOString().slice(0, 10);
    return { aircraft_id: scratch.id, logbook_id: book.id, page_id: pg.id, owner_confirmed: false, entry_date: d, tach: 1000 + n * 5, description: `Changed oil and filter, entry ${n + 1}.` };
  }));
  const { error: ee } = await admin.from("log_entry").insert(rows);
  if (ee) throw new Error(ee.message);

  await chooseDesign(page, "v2", `${scratch.path}/logbooks/review/${pages[0].id}`);
  await expect(page.getByRole("button", { name: /Confirm page and next/ })).toBeVisible();

  // A dialog owns the keyboard: Shift+Enter under the shortcut sheet confirms nothing.
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(new RegExp(`/logbooks/review/${pages[0].id}$`));

  // Shift+Enter either saves the page ("Saving…", then the next page) or moves to the first field still waiting for
  // a decision, which `a` accepts. Repeat until the page saves.
  const confirmButton = page.getByRole("button", { name: /Confirm page and next|Mark page reviewed and next|Saving…/ });
  for (let p = 0; p < pages.length; p++) {
    const here = page.url();
    await expect(confirmButton).toContainText(/Confirm page and next|Mark page reviewed and next/);
    for (let tries = 0; tries < 150 && page.url() === here; tries++) {
      await page.keyboard.press("Shift+Enter");
      const saving = await confirmButton.filter({ hasText: "Saving…" }).waitFor({ timeout: 700 }).then(() => true, () => false);
      if (saving || page.url() !== here) {
        await page.waitForURL((u) => u.toString() !== here, { timeout: 30_000 });
        break;
      }
      await page.keyboard.press("a"); // accept the field the desk moved to
    }
    expect(page.url(), `page ${p + 1} was not confirmed`).not.toBe(here);
  }
  await expect(page).toHaveURL(/\/logbooks\/review\?done=/);
  const { count } = await admin.from("log_entry").select("id", { count: "exact", head: true }).eq("aircraft_id", scratch.id).eq("owner_confirmed", true);
  expect(count).toBe(100);
});
