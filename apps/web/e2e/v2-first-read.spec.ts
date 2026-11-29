import { createClient } from "@supabase/supabase-js";
import { test, expect as baseExpect } from "./fixtures";
import { chooseDesign } from "./design";

const expect = baseExpect.configure({ timeout: 15_000 });

// WEB-14 / W-BOOKS-09: once a book's pages are all read and confirmed, First read summarises what it revealed, each
// finding pinned to its page, and Pages links to it.
test("new design: after the first book is read, First read renders the summary", async ({ page, scratch }) => {
  test.setTimeout(90_000);
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const { data: book, error: be } = await admin.from("logbook").select("id").eq("aircraft_id", scratch.id).eq("type", "airframe").single();
  if (be || !book) throw new Error(be?.message ?? "no airframe book");
  const pages = Array.from({ length: 10 }, (_, i) => ({
    aircraft_id: scratch.id, logbook_id: book.id, storage_path: `${scratch.id}/e2e/first-read-${i + 1}.jpg`,
    page_sequence: i + 1, extraction_status: "extracted", review_status: "confirmed",
  }));
  const { data: rows, error: pe } = await admin.from("page").insert(pages).select("id, page_sequence");
  if (pe || !rows) throw new Error(pe?.message ?? "pages");
  const byNo = new Map(rows.map((r) => [r.page_sequence, r.id]));
  const entries = Array.from({ length: 10 }, (_, i) => ({
    aircraft_id: scratch.id, logbook_id: book.id, page_id: byNo.get(i + 1), owner_confirmed: true,
    entry_date: `${2010 + i}-05-01`, tach: 1000 + i * 50,
    description: i === 6 ? "Installed Garmin GTN 650 per STC SA01234." : "Annual inspection completed. Aircraft airworthy.",
  }));
  const { error: ee } = await admin.from("log_entry").insert(entries);
  if (ee) throw new Error(ee.message);

  await chooseDesign(page, "v2", `${scratch.path}/logbooks/pages`);
  await page.getByRole("link", { name: "First read" }).click();
  await expect(page).toHaveURL(/\/logbooks\/first-read\?book=airframe$/);
  await expect(page.getByRole("heading", { name: "What the airframe logbook told us." })).toBeVisible();
  await expect(page.getByText(/10 pages from .* read and confirmed\./)).toBeVisible();
  const big = page.getByRole("region", { name: /Big changes/ }).or(page.locator("section", { hasText: "Big changes" })).first();
  await expect(big).toContainText("GTN 650");
  await expect(big.getByRole("link", { name: /Airframe p\. 7/ })).toBeVisible();
  await expect(page.getByText("Built only from entries you confirmed.")).toBeVisible();
});
