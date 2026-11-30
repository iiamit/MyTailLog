import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { test, expect as baseExpect } from "./fixtures";
import { chooseDesign } from "./design";

const expect = baseExpect.configure({ timeout: 15_000 });
const admin = () => createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);

// WEB-11: `/` focuses Search or ask and Enter on words searches without asking the reader.
test("new design: / focuses the Ask field, and Enter on words never calls the reader", async ({ page, scratch }) => {
  const asks: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && /\/api\/aircraft\/[^/]+\/ask$/.test(r.url())) asks.push(r.url()); });
  await chooseDesign(page, "v2", `${scratch.path}/status`);
  await expect(page.locator("aside.rail")).toBeVisible();
  await page.keyboard.press("/");
  await expect(page).toHaveURL(/\/ask$/);
  const field = page.getByRole("searchbox", { name: /Search the logbooks, or ask a question/ });
  await expect(field).toBeFocused();
  await field.fill("annual inspection");
  await expect(page.getByText(/to search confirmed entries/)).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Matching entries" })).toBeVisible();
  await page.getByRole("heading", { name: "Matching entries" }).click(); // leave the field
  await page.keyboard.press("/");
  await expect(field).toBeFocused();
  expect(await field.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, "annual inspection".length]);
  expect(asks, "a keyword search called the reader").toEqual([]);
});

// WEB-22: j/k on the Logbooks list and Maintenance, Esc clears the selection, the switcher keeps the sub-tab.
test("new design: j/k rows on the list and Maintenance, Esc, and the switcher", async ({ page, scratch }) => {
  test.setTimeout(120_000);
  const db = admin();
  const { data: book } = await db.from("logbook").select("id").eq("aircraft_id", scratch.id).eq("type", "airframe").single();
  const { data: rows, error: ee } = await db.from("log_entry").insert([1, 2, 3].map((i) => ({
    aircraft_id: scratch.id, logbook_id: book!.id, owner_confirmed: true, entry_date: `2024-0${i}-15`, tach: 1000 + i, description: `Entry number ${i}.`,
  }))).select("id, entry_date").order("entry_date", { ascending: false });
  if (ee || !rows) throw new Error(ee?.message ?? "entries");
  const { data: items, error: ie } = await db.from("maintenance_item").insert([
    { aircraft_id: scratch.id, kind: "annual", label: "Annual inspection", regulatory: true, interval_months: 12, last_done_date: "2026-03-01" },
    { aircraft_id: scratch.id, kind: "elt", label: "ELT inspection", regulatory: true, interval_months: 12, last_done_date: "2026-02-01" },
  ]).select("id");
  if (ie || !items) throw new Error(ie?.message ?? "items");

  await chooseDesign(page, "v2", `${scratch.path}/logbooks/list`);
  await expect(page.getByText("Entry number 3.")).toBeVisible();
  // The server-rendered row may precede hydration and its keyboard listener.
  await expect(async () => {
    await page.keyboard.press("j");
    await expect(page).toHaveURL(/[?&]stop=/, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  const first = new URL(page.url()).searchParams.get("stop");
  await page.keyboard.press("j");
  await expect.poll(() => new URL(page.url()).searchParams.get("stop")).not.toBe(first);
  await page.keyboard.press("k");
  await expect.poll(() => new URL(page.url()).searchParams.get("stop")).toBe(first);
  await page.keyboard.press("Escape");
  await expect.poll(() => new URL(page.url()).searchParams.get("stop")).toBeNull();

  await page.goto(`${scratch.path}/maintenance/items`);
  await expect(page.getByText("ELT inspection").first()).toBeVisible();
  await expect(async () => {
    await page.keyboard.press("j");
    await expect(page).toHaveURL(/[?&]item=/, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  const firstItem = new URL(page.url()).searchParams.get("item");
  await page.keyboard.press("j");
  await expect.poll(() => new URL(page.url()).searchParams.get("item")).not.toBe(firstItem);

  // The switcher: another aircraft of the same owner, the sub-tab kept, the role line shown.
  const { data: owner } = await db.from("aircraft").select("owner_id").eq("id", scratch.id).single();
  const other = randomUUID();
  const { error: ae } = await db.from("aircraft").insert({ id: other, owner_id: owner!.owner_id, tail_number: `NK${other.slice(0, 4).toUpperCase()}`, make: "Piper", model: "PA-28", engine_serials: [], prop_serials: [] });
  if (ae) throw new Error(ae.message);
  try {
    await page.goto(`${scratch.path}/maintenance/squawks`);
    const plate = page.locator("aside.rail").getByRole("button", { name: /Switch aircraft/ });
    await plate.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: "Aircraft" });
    await expect(menu).toBeVisible();
    await expect(menu.getByText(/you are the owner/).first()).toBeVisible();
    const target = menu.getByRole("menuitem", { name: new RegExp(`NK${other.slice(0, 4).toUpperCase()}`) });
    await target.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/aircraft/${other}/maintenance/squawks$`));
  } finally {
    await db.from("aircraft").delete().eq("id", other);
  }
});
