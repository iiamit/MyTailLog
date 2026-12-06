import { createConsentedUser } from "./consent";
import { test, expect } from "./fixtures";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

// CSV wizard parsing and idempotency are covered in v2-csv-import; these API guards reject invalid input and viewers.
const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};

test("csv import: the route refuses what the stub could never rescue", async ({ page, scratch }) => {
  const url = `/api/aircraft/${scratch.id}/import/csv`;

  // A PDF is not a CSV, however well the mapping call would have gone.
  const pdf = { name: "blank.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n") };
  const wrongType = await page.request.post(url, { multipart: { file: pdf, step: "analyze" } });
  expect(wrongType.status()).toBe(415);

  // A file with no data rows under the header.
  const headerOnly = { name: "empty.csv", mimeType: "text/csv", buffer: Buffer.from("Date,Squawk\n") };
  const noRows = await page.request.post(url, { multipart: { file: headerOnly, step: "analyze" } });
  expect(noRows.status()).toBe(422);

  // Over the row cap, reported as a message rather than a timeout.
  const big = ["Date,Squawk", ...Array(5001).fill("2026-01-02,Annual")].join("\n");
  const tooManyRows = await page.request.post(url, {
    multipart: { file: { name: "big.csv", mimeType: "text/csv", buffer: Buffer.from(big) }, step: "analyze" },
  });
  expect(tooManyRows.status()).toBe(413);
  expect(await tooManyRows.text()).toContain("the limit is 5000");

  // And a mapping with no date column is refused no matter who proposed it —
  // which is exactly what happens when the stub can't name a file's columns.
  const file = { name: "x.csv", mimeType: "text/csv", buffer: Buffer.from("Foo,Bar\n1,2\n") };
  const noDate = await page.request.post(url, {
    multipart: { file, step: "preview", mapping: JSON.stringify(["ignore", "ignore"]) },
  });
  expect(noDate.status()).toBe(422);
  expect(await noDate.text()).toContain("Map one column to Date");
});

// Import is a WRITE. RLS scopes rows, not columns — a viewer can read the
// aircraft, so can_edit_aircraft on the route is the only thing stopping them
// adding history to someone else's records.
test("csv import: a read-only viewer cannot import", async ({ page }) => {
  const admin = createClient(env("TEST_SUPABASE_URL"), env("TEST_SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false },
  });
  const email = env("TEST_USER_EMAIL");

  const victim = await createConsentedUser(admin, {
    email: `csv-victim-${randomUUID().slice(0, 8)}@e2e.invalid`,
    password: randomUUID(),
    email_confirm: true,
  });
  const victimId = victim.data.user!.id;
  const victimAc = randomUUID();

  try {
    await admin.from("aircraft").insert({
      id: victimAc,
      owner_id: victimId,
      tail_number: "NC" + victimAc.slice(0, 4).toUpperCase(),
      engine_serials: [],
      prop_serials: [],
    });
    await admin.from("logbook").insert({ aircraft_id: victimAc, type: "airframe" });
    await admin.from("aircraft_share").insert({
      aircraft_id: victimAc,
      invited_email: email,
      role: "viewer",
      invited_by: victimId,
    });

    const res = await page.request.post(`/api/aircraft/${victimAc}/import/csv`, {
      multipart: { file: { name: "m.csv", mimeType: "text/csv", buffer: Buffer.from("Date,Squawk\n2026-01-02,Annual\n") }, step: "analyze" },
    });
    expect(res.status(), "a viewer must not be able to import").toBe(403);

    // Nothing was written, and no AI call was spent getting there.
    const { count } = await admin
      .from("log_entry")
      .select("id", { count: "exact", head: true })
      .eq("aircraft_id", victimAc);
    expect(count ?? 0).toBe(0);
  } finally {
    await admin.from("aircraft").delete().eq("id", victimAc);
    await admin.auth.admin.deleteUser(victimId);
  }
});
