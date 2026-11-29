import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { test, expect } from "./fixtures";

test("new design: a read page is confirmed from the review desk", async ({ page, scratch }) => {
  test.setTimeout(60_000);
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const { data: book } = await admin.from("logbook").select("id").eq("aircraft_id", scratch.id).eq("type", "airframe").single();
  const pageId = randomUUID();
  const { error: pageError } = await admin.from("page").insert({
    id: pageId, aircraft_id: scratch.id, logbook_id: book!.id,
    storage_path: `${scratch.id}/e2e-review.jpg`, page_sequence: 1,
    review_status: "unreviewed", extraction_status: "extracted",
  });
  expect(pageError).toBeNull();
  const { data: entry, error: entryError } = await admin.from("log_entry").insert({
    aircraft_id: scratch.id, logbook_id: book!.id, page_id: pageId,
    entry_date: "2026-03-14", description: "Inspected landing gear",
  }).select("id").single();
  expect(entryError).toBeNull();

  await page.goto(`/api/ui?design=v2&next=${encodeURIComponent(`${scratch.path}/logbooks/review`)}`);
  await page.getByRole("link", { name: "Open in the desk" }).first().click();
  await expect.poll(() => new URL(page.url()).pathname).toBe(`${scratch.path}/logbooks/review/${pageId}`);
  for (const composing of [{ isComposing: true, keyCode: 13 }, { isComposing: false, keyCode: 229 }]) {
    const prevented = await page.evaluate((composition) => {
      const event = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true, ...composition });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }, composing);
    expect(prevented, "IME confirmation must not confirm the page").toBe(false);
  }
  expect((await admin.from("log_entry").select("owner_confirmed").eq("id", entry!.id).single()).data?.owner_confirmed).toBe(false);
  await page.getByRole("button", { name: /Confirm page and next/ }).click();
  await expect.poll(async () => (await admin.from("log_entry").select("owner_confirmed").eq("id", entry!.id).single()).data?.owner_confirmed).toBe(true);
  await expect.poll(async () => (await admin.from("page").select("review_status").eq("id", pageId).single()).data?.review_status).toBe("confirmed");
  await page.goto(`${scratch.path}/logbooks/entries/${entry!.id}`);
  await expect(page.getByText("Inspected landing gear").first()).toBeVisible();
});

test("review desk refuses to overwrite an entry changed after rendering", async ({ page, scratch }) => {
  test.setTimeout(60_000);
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const { data: book } = await admin.from("logbook").select("id").eq("aircraft_id", scratch.id).eq("type", "airframe").single();
  const pageId = randomUUID();
  const { error } = await admin.from("page").insert({ id: pageId, aircraft_id: scratch.id, logbook_id: book!.id,
    storage_path: `${scratch.id}/e2e-stale-review.jpg`, page_sequence: 1, review_status: "unreviewed", extraction_status: "extracted" });
  expect(error).toBeNull();
  const { data: entry, error: insertError } = await admin.from("log_entry").insert({ aircraft_id: scratch.id,
    logbook_id: book!.id, page_id: pageId, entry_date: "2026-03-14", description: "Inspected landing gear" }).select("id").single();
  expect(insertError).toBeNull();
  await page.goto(`/api/ui?design=v2&next=${encodeURIComponent(`${scratch.path}/logbooks/review/${pageId}`)}`);
  await expect(page.getByRole("button", { name: /Confirm page and next/ })).toBeVisible();
  const { error: editError } = await admin.from("log_entry").update({ description: "Updated on another device" }).eq("id", entry!.id);
  expect(editError).toBeNull();
  await page.getByRole("button", { name: /Confirm page and next/ }).click();
  // The conflict must return promptly; a serialization retry loop would leave Saving… forever.
  await expect(page.locator("p[aria-hidden=true]").filter({ hasText: "An entry changed; reload before confirming" })).toBeVisible({ timeout: 10_000 });
  const { data: saved } = await admin.from("log_entry").select("description, owner_confirmed").eq("id", entry!.id).single();
  expect(saved).toMatchObject({ description: "Updated on another device", owner_confirmed: false });
});

test("confirming on the v2 review desk updates the gap list", async ({ page, scratch }) => {
  test.setTimeout(60_000);
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const { data: book } = await admin.from("logbook").select("id").eq("aircraft_id", scratch.id).eq("type", "airframe").single();
  const pageId = randomUUID();
  expect((await admin.from("page").insert({ id: pageId, aircraft_id: scratch.id, logbook_id: book!.id,
    storage_path: `${scratch.id}/e2e-gap-review.jpg`, page_sequence: 1, review_status: "unreviewed", extraction_status: "extracted" })).error).toBeNull();
  // Confirmed 1998 and 2005 entries leave a stored 7-year gap; the read page holds 2000, 2002 and 2004.
  const row = (entry_date: string, owner_confirmed: boolean) => ({ aircraft_id: scratch.id, logbook_id: book!.id, page_id: pageId,
    entry_date, description: `Oil and filter changed ${entry_date}`, owner_confirmed });
  expect((await admin.from("log_entry").insert([row("1998-01-01", true), row("2000-01-01", false),
    row("2002-01-01", false), row("2004-01-01", false), row("2005-01-01", true)])).error).toBeNull();
  const { data: gap, error: gapError } = await admin.from("logbook_gap").insert({ aircraft_id: scratch.id, logbook_id: book!.id,
    from_date: "1998-01-01", to_date: "2005-01-01", source: "coverage_rule" }).select("id").single();
  expect(gapError).toBeNull();

  await page.goto(`/api/ui?design=v2&next=${encodeURIComponent(`${scratch.path}/logbooks/review/${pageId}`)}`);
  await page.getByRole("button", { name: /Confirm page and next/ }).click();
  await expect.poll(async () => (await admin.from("page").select("review_status").eq("id", pageId).single()).data?.review_status).toBe("confirmed");
  await expect.poll(async () => (await admin.from("logbook_gap").select("status").eq("id", gap!.id).single()).data?.status).toBe("filled");
});
