import { createClient } from "@supabase/supabase-js";
import { test, expect } from "./fixtures";

// Small hosted canary; the complete regression suite runs against local Supabase.
test("storage, RLS and native sync work through the deployed services", async ({ page, scratch }) => {
  const url = process.env.TEST_SUPABASE_URL!;
  const key = process.env.TEST_SUPABASE_ANON_KEY!;
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const owner = createClient(url, key, options);
  const anonymous = createClient(url, key, options);
  const { data, error } = await owner.auth.signInWithPassword({ email: process.env.TEST_USER_EMAIL!, password: process.env.TEST_USER_PASSWORD! });
  expect(error).toBeNull();
  const path = `${scratch.id}/hosted-smoke.png`;
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==", "base64");
  try {
    expect((await owner.storage.from("logbook-pages").upload(path, pixel, { contentType: "image/png" })).error).toBeNull();
    const download = await owner.storage.from("logbook-pages").download(path);
    expect(download.error).toBeNull();
    expect(Buffer.from(await download.data!.arrayBuffer())).toEqual(pixel);
    const hidden = await anonymous.from("aircraft").select("id").eq("id", scratch.id);
    expect(hidden.error).toBeNull();
    expect(hidden.data).toEqual([]);
    expect((await anonymous.storage.from("logbook-pages").download(path)).error).not.toBeNull();
    const pull = await page.request.get(`/api/sync/v2/pull?cursor=0&aircraftId=${scratch.id}`, {
      headers: { Authorization: `Bearer ${data.session!.access_token}` },
    });
    expect(pull.status()).toBe(200);
    const body = await pull.json();
    expect(body.changes.some((change: { table: string; id: string }) => change.table === "aircraft" && change.id === scratch.id)).toBe(true);
    await page.goto("/dashboard");
    await expect(page.getByText(scratch.tail, { exact: true }).first()).toBeVisible();
  } finally {
    expect((await owner.storage.from("logbook-pages").remove([path])).error).toBeNull();
    await owner.auth.signOut({ scope: "local" });
  }
});
