import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

// Sharing write journey: the owner invites an email (addShare) and removes it
// (removeShare), verified at the DB level.
const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};

for (const role of ["viewer", "editor"] as const) {
test(`sharing: ${role} invite creates a share, then remove deletes it`, async ({ page, scratch }) => {
  const admin = createClient(env("TEST_SUPABASE_URL"), env("TEST_SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false },
  });
  const invite = `share-${randomUUID().slice(0, 8)}@e2e.invalid`;

  await chooseDesign(page, "v2", `${scratch.path}/share`);
  await page.getByLabel("Email", { exact: true }).fill(invite);
  await page.locator("form").filter({ has: page.getByLabel("Email", { exact: true }) }).getByText(role === "editor" ? "Can edit" : "Can view", { exact: true }).click();
  await page.getByRole("button", { name: /Invite/ }).click();

  await expect
    .poll(async () => {
      const { data } = await admin
        .from("aircraft_share")
        .select("role")
        .eq("aircraft_id", scratch.id)
        .eq("invited_email", invite);
      return data?.[0]?.role ?? null;
    }, { timeout: 15000 })
    .toBe(role);

  // This must distinguish saved access from a failed email, not silently succeed.
  await expect(page.getByRole("status")).toHaveText(`Access added, but the email didn't send. Tell them to sign in with ${invite}.`);

  // The invited row now shows a Remove button (the owner row has none).
  await page.getByRole("button", { name: "Remove", exact: true }).first().click();
  await page.getByRole("button", { name: "Remove access", exact: true }).click();

  await expect
    .poll(async () => {
      const { data } = await admin
        .from("aircraft_share")
        .select("id")
        .eq("aircraft_id", scratch.id)
        .eq("invited_email", invite);
      return data?.length ?? 0;
    }, { timeout: 15000 })
    .toBe(0);
});
}
