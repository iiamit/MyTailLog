import { createConsentedUser } from "./consent";
import { test, expect } from "./fixtures";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

// A confirmed entry is required for an answer; the reader cannot cite an
// unconfirmed draft or an empty aircraft.
test("ask: a question returns a cited answer", async ({ page, scratch }) => {
  test.setTimeout(90_000);
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const { data: book, error: bookError } = await admin.from("logbook").select("id").eq("aircraft_id", scratch.id).eq("type", "airframe").single();
  expect(bookError).toBeNull();
  const { error } = await admin.from("log_entry").insert({
    aircraft_id: scratch.id, logbook_id: book!.id, entry_date: "2026-01-01",
    description: "Annual inspection completed", owner_confirmed: true,
  });
  expect(error).toBeNull();
  // Ask has a per-account rolling cap. A fresh account keeps repeated CI runs independent of earlier questions.
  const { data: original, error: ownerError } = await admin.from("aircraft").select("owner_id").eq("id", scratch.id).single();
  expect(ownerError).toBeNull();
  const email = `ask-${randomUUID()}@e2e.invalid`;
  const password = randomUUID() + "A1!";
  const { data: actor, error: userError } = await createConsentedUser(admin, { email, password, email_confirm: true });
  expect(userError).toBeNull();
  try {
    expect((await admin.from("aircraft").update({ owner_id: actor.user!.id }).eq("id", scratch.id)).error).toBeNull();
    await page.context().clearCookies();
    await page.goto(`/login?next=${encodeURIComponent(`/v2${scratch.path}/ask`)}`);
    await page.getByRole("button", { name: /^(?:Password|Use a password)$/ }).click();
    await page.locator("#email").fill(email);
    await page.locator("#password").fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();

    await page.getByRole("searchbox", { name: /search the logbooks, or ask a question/i }).fill("When was the last annual?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByText("E2E stubbed answer.")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "Source entries" })).toBeVisible();
  } finally {
    expect((await admin.from("aircraft").update({ owner_id: original!.owner_id }).eq("id", scratch.id)).error).toBeNull();
    expect((await admin.auth.admin.deleteUser(actor.user!.id)).error).toBeNull();
  }
});
