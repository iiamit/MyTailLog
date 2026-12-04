import { createConsentedUser } from "./consent";
import { createClient } from "@supabase/supabase-js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { test, expect } from "./fixtures";
import { chooseDesign } from "./design";

// Owner decision 3 (migration 0195): Transfer to an email with no account leaves a pending transfer; the aircraft stays
// with the owner, who can cancel; a buyer who signs up with that email claims it through its link. Needs 0195 on the
// TEST project: until the PR merges and the owner's pipeline applies it, this spec fails there.
const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};
const admin = () => createClient(env("TEST_SUPABASE_URL"), env("TEST_SUPABASE_SECRET_KEY"), { auth: { persistSession: false } });

test("transfer to an email with no account: pending, then cancelled, and the aircraft never moves", async ({ page, scratch }) => {
  test.setTimeout(60_000);
  const buyer = `buyer-${randomUUID().slice(0, 8)}@e2e.invalid`;
  await chooseDesign(page, "v2", `${scratch.path}/details`);
  await page.getByLabel("New owner's email").fill(buyer);
  await page.getByRole("button", { name: `Transfer ${scratch.tail}` }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: `Transfer ${scratch.tail}` }).click();

  await expect(page.getByText(`Waiting for ${buyer} to accept ${scratch.tail}`)).toBeVisible({ timeout: 15_000 });
  const { data: row } = await admin().from("pending_transfer").select("status, buyer_email, from_owner").eq("aircraft_id", scratch.id).single();
  expect(row).toMatchObject({ status: "pending", buyer_email: buyer });
  const { data: ac } = await admin().from("aircraft").select("owner_id").eq("id", scratch.id).single();
  expect(ac?.owner_id).toBe(row?.from_owner);

  // Share shows it too.
  await page.goto(`${scratch.path}/share`);
  await expect(page.getByText(`${buyer} has until`)).toBeVisible();

  await page.goto(`${scratch.path}/details`);
  await page.getByRole("button", { name: `Cancel the transfer of ${scratch.tail}` }).click();
  await expect(page.getByText("Transfer cancelled. The link no longer works.")).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await admin().from("pending_transfer").select("status").eq("aircraft_id", scratch.id).single()).data?.status).toBe("cancelled");
});

test("a buyer who signs up with the invited email claims the transfer through its link", async ({ browser, scratch }) => {
  test.setTimeout(60_000);
  const db = admin();
  const buyer = `claim-${randomUUID().slice(0, 8)}@e2e.invalid`;
  const password = randomBytes(18).toString("base64url");
  const token = randomBytes(32).toString("base64url");
  const { data: owner } = await db.from("aircraft").select("owner_id").eq("id", scratch.id).single();
  // The email isn't readable here, so the test plants the row the owner's Transfer makes, with a token it knows.
  const { error: pe } = await db.from("pending_transfer").insert({
    aircraft_id: scratch.id, from_owner: owner!.owner_id, buyer_email: buyer,
    token_hash: createHash("sha256").update(token).digest("hex"), keep_access_as: "none",
  });
  expect(pe).toBeNull();

  // Anonymous: the link names the aircraft and asks for an account.
  const anon = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const anonPage = await anon.newPage();
  await anonPage.goto(`/transfer/${token}`);
  await expect(anonPage.getByRole("heading", { name: `${scratch.tail} is being transferred to you.` })).toBeVisible();
  await expect(anonPage.getByRole("link", { name: "Make a free account" })).toHaveAttribute("href", /next=%2Ftransfer%2F/);
  await anon.close();

  const { data: created, error: ce } = await createConsentedUser(db, { email: buyer, password, email_confirm: true });
  expect(ce).toBeNull();
  try {
    const client = createClient(env("TEST_SUPABASE_URL"), env("TEST_SUPABASE_ANON_KEY"), { auth: { persistSession: false } });
    const { error: se } = await client.auth.signInWithPassword({ email: buyer, password });
    expect(se).toBeNull();
    const { data: claimed, error: claimError } = await client.rpc("claim_pending_transfer", { p_token_hash: createHash("sha256").update(token).digest("hex") });
    expect(claimError).toBeNull();
    expect(claimed).toMatchObject({ aircraft_id: scratch.id, tail: scratch.tail });
    const { data: ac } = await db.from("aircraft").select("owner_id").eq("id", scratch.id).single();
    expect(ac?.owner_id).toBe(created.user!.id);
    // A second claim of the same link is refused.
    const again = await client.rpc("claim_pending_transfer", { p_token_hash: createHash("sha256").update(token).digest("hex") });
    expect(again.error?.message).toMatch(/already claimed/);
  } finally {
    // Hand the scratch aircraft back so its teardown runs as usual, then drop the buyer.
    await db.from("aircraft").update({ owner_id: owner!.owner_id }).eq("id", scratch.id);
    if (created?.user) await db.auth.admin.deleteUser(created.user.id);
  }
});
