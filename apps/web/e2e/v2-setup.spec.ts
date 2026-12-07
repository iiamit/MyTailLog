import { createClient } from "@supabase/supabase-js";
import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";

// Status-first setup, W-SETUP-01. F01 reaches "status ready" (a dated annual and a current meter,
// owner_status_ready in 0066) on one screen without scanning anything, and the last annual can be read from a
// photographed page inline. The page read runs through the E2E_STUB_AI double, which returns one annual dated
// 2026-07-14; it lands AI-read and only "That's right" moves the annual.

const admin = () => createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

async function annualLastDone(id: string) {
  const { data } = await admin().from("maintenance_item").select("last_done_date").eq("aircraft_id", id).eq("kind", "annual").maybeSingle();
  return data?.last_done_date ?? null;
}

test("F01: setup reaches status ready without scanning, and /start moves to setup", async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await chooseDesign(page, "v2", `${scratch.path}/status`);

  // The old guided start is retired for the new design: a temporary design-dependent redirect to setup.
  const start = await page.request.get(`${scratch.path}/start`, { maxRedirects: 0 });
  expect(start.status(), "/start").toBe(307);
  expect(start.headers()["cache-control"]).toBe("private, no-store");
  expect(new URL(start.headers().location, page.url()).pathname).toBe(`${scratch.path}/setup`);

  await page.goto(`${scratch.path}/setup`);
  await expect(page.getByRole("heading", { name: "Start with one maintenance page" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Photograph one page", exact: true })).toHaveAttribute("href", `${scratch.path}/logbooks/add?book=airframe&capture=1`);
  await expect(page.getByText(/leave the dates blank/i)).toHaveCount(0);
  // One page leads; current meters and manual inspection dates remain available, with a phone hand-off.
  await expect(page.getByRole("heading", { name: "Your page, from paper to review" })).toBeVisible();
  await expect(page.getByRole("img", { name: /QR code/ })).toBeVisible();

  // 1. Meters today.
  await page.getByLabel("Tach", { exact: true }).fill("321.4");
  await page.getByRole("button", { name: "Save meters" }).click();
  await expect(page.getByText("Saved.").first()).toBeVisible({ timeout: 20_000 });

  // 2. The last annual, typed. Every answer can be changed after it is saved: a mistyped, too-recent date is
  // corrected to the earlier, right one (moving last-done backward, which only the owner's own answer may do).
  const mistyped = daysAgo(30);
  const annualDate = daysAgo(100);
  await page.getByLabel("Date of the last annual").fill(mistyped);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => annualLastDone(scratch.id), { timeout: 20_000 }).toBe(mistyped);
  const lastAnnual = page.locator("section", { has: page.getByRole("heading", { name: "Last annual" }) });
  await expect(lastAnnual.getByText(", your answer")).toBeVisible();
  await lastAnnual.getByRole("button", { name: "Change" }).click();
  await expect(lastAnnual.getByLabel("Date of the last annual")).toHaveValue(mistyped);
  await lastAnnual.getByLabel("Date of the last annual").fill(annualDate);
  await lastAnnual.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => annualLastDone(scratch.id), { timeout: 20_000 }).toBe(annualDate);
  await expect(lastAnnual.getByText(", your answer")).toBeVisible();
  await expect(lastAnnual.getByRole("button", { name: "Change" })).toBeVisible();

  // 3. Reminders are offered on the same screen (first-enrollment default: e2e/first-enrollment-reminders.spec.ts).
  await expect(page.getByRole("checkbox", { name: /Email me before anything comes due/ })).toBeVisible();

  // The first verdict, then Status: no longer the setup situation, with "What we know" while nothing is scanned.
  await expect(page.getByText("Nothing to show yet.")).toHaveCount(0);
  await page.getByRole("link", { name: "Done, show my status" }).click();
  await page.waitForURL(`**${scratch.path}/status`);
  await expect(page.getByText("Nothing to show yet.")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Optional setup details" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "What we know" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Start with one maintenance page" })).toBeVisible();

  const db = admin();
  const { count: readings } = await db.from("hours_reading").select("id", { count: "exact", head: true }).eq("aircraft_id", scratch.id);
  expect(readings ?? 0, "a current meter").toBeGreaterThan(0);
  const { count: pages } = await db.from("page").select("id", { count: "exact", head: true }).eq("aircraft_id", scratch.id);
  expect(pages ?? 0, "nothing was scanned").toBe(0);
});

test("setup: the last annual read from a photographed page counts only after That's right", async ({ page, scratch }) => {
  test.setTimeout(180_000);
  const db = admin();
  try {
    await chooseDesign(page, "v2", `${scratch.path}/setup`);
    await page.getByRole("button", { name: "Find it on a scanned page" }).click();
    await page.getByLabel("Photograph or upload the page").setInputFiles("e2e/fixtures/blank.pdf");

    await expect(page.getByText("Which entry is the annual?")).toBeVisible({ timeout: 120_000 });
    const entry = page.getByRole("radio").first();
    await expect(entry).toBeChecked();
    await expect(page.getByText("read by AI")).toBeVisible();
    await expect(page.getByLabel("Annual date")).toHaveValue("2026-07-14");

    // Read, not confirmed: the annual has not moved and the entry waits in Review.
    expect(await annualLastDone(scratch.id)).toBeNull();
    const { data: before } = await db.from("log_entry").select("id,owner_confirmed").eq("aircraft_id", scratch.id);
    expect(before?.length).toBe(1);
    expect(before?.[0].owner_confirmed).toBe(false);

    await page.getByRole("button", { name: "That's right" }).click();
    await expect.poll(() => annualLastDone(scratch.id), { timeout: 20_000 }).toBe("2026-07-14");
    const { data: after } = await db.from("log_entry").select("owner_confirmed").eq("id", before![0].id).single();
    expect(after?.owner_confirmed).toBe(true);
  } finally {
    const { data } = await db.from("page").select("storage_path,thumbnail_path").eq("aircraft_id", scratch.id);
    const keys = (data ?? []).flatMap((p) => [p.storage_path, p.thumbnail_path].filter((key): key is string => !!key));
    if (keys.length) await db.storage.from("logbook-pages").remove(keys);
  }
});
