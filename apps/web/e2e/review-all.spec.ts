import { test, expect } from "./fixtures";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { chooseDesign } from "./design";

// Exercise the active review desk independently of the account design default.
test.beforeEach(async ({ page }) => {
  await chooseDesign(page, "v2", "/hangar");
});

// The review desk keeps its scan beside the entry and supports keyboard zoom and shortcut-dialog focus.
//
// Reported from the field: verifying a transcription meant clicking the 48px
// group thumbnail, reading the full-screen lightbox, closing it, and repeating
// for the next entry. The scan now sits beside its entries, the way the
// single-page reviewer has always shown it.
//
// What's asserted is the property that made the loop necessary — the scan is
// rendered inline at a size you can actually read — rather than the class names
// that happen to achieve it.

const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};

test("review all: a page's scan is readable beside its entries, not a thumbnail", async ({
  page,
  scratch,
}) => {
  const admin = createClient(env("TEST_SUPABASE_URL"), env("TEST_SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false },
  });

  const { data: logbooks } = await admin
    .from("logbook")
    .select("id, type")
    .eq("aircraft_id", scratch.id);
  const airframe = logbooks!.find((l) => l.type === "airframe")!.id;

  const pageId = randomUUID();
  // No real blob — the layout is what's under test, and a broken <img> still
  // lays out at its CSS size.
  const { error: pErr } = await admin.from("page").insert({
    id: pageId,
    aircraft_id: scratch.id,
    logbook_id: airframe,
    storage_path: `${scratch.id}/e2e-review-all.jpg`,
    page_sequence: 1,
    review_status: "unreviewed",
    extraction_status: "extracted",
  });
  expect(pErr, `seed page: ${pErr?.message}`).toBeFalsy();

  const description = `Engine entry ${randomUUID().slice(0, 8)}`;
  const { error: eErr } = await admin.from("log_entry").insert({
    aircraft_id: scratch.id,
    logbook_id: airframe,
    page_id: pageId,
    entry_date: "2026-03-14",
    description,
  });
  expect(eErr, `seed entry: ${eErr?.message}`).toBeFalsy();

  // Supply a readable scan so the real viewer, rather than its network-error placeholder, is exercised.
  await page.route(`**/api/page/${pageId}/image*`, (route) => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"><rect width="900" height="1200" fill="white"/><text x="30" y="60">Scanned logbook page</text></svg>',
  }));
  await page.goto(`${scratch.path}/logbooks/review/${pageId}`);
  await expect(page.getByText(description, { exact: true })).toBeVisible();
  const scan = page.locator(`img[src*="/api/page/${pageId}/image"]`).first();
  await expect(scan).toBeVisible();
  const box = await scan.boundingBox();
  expect(box!.width, "the scan remains readable beside the entry").toBeGreaterThan(240);
  const viewer = page.getByRole("group", { name: /scanned page.*Use plus and minus/ });
  await viewer.focus();
  await page.keyboard.press("+");
  await expect(viewer).toHaveAttribute("data-zoom", "1.5");
  await page.keyboard.press("0");
  await expect(viewer).toHaveAttribute("data-zoom", "1");

  // A modal owns keyboard focus; closing restores the invoking control without confirming any entry.
  await viewer.focus();
  await page.keyboard.press("?");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog).toBeVisible();
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeFocused();
  await viewer.evaluate((el) => (el as HTMLElement).focus());
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(viewer).toBeFocused();
  const { data: saved } = await admin.from("log_entry").select("owner_confirmed").eq("page_id", pageId).single();
  expect(saved?.owner_confirmed).toBe(false);
});
