import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

function config(database, hosted = false, website = "http://localhost:3000") {
  return spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    'import config from "./playwright.config.ts"; const c = config.default ?? config; console.log(c.projects[1].testMatch?.toString() ?? "full");'], {
    cwd: new URL("../", import.meta.url), encoding: "utf8",
    env: { ...process.env, TEST_SUPABASE_URL: database, E2E_HOSTED_SMOKE: hosted ? "1" : "0", E2E_BASE_URL: website },
  });
}

test("full browser suites cannot spend hosted Supabase quota", () => {
  assert.equal(config("http://127.0.0.1:54321").status, 0);
  assert.notEqual(config("http://127.0.0.1:54321", false, "https://mytaillog.com").status, 0);
  assert.notEqual(config("http://127.0.0.1:54321", false, "http://localhost.evil.example:3000").status, 0);
  for (const url of ["https://arpirbajxbrjbkldteaz.supabase.co", "https://qyhoehgretgrgaxoledy.supabase.co"]) {
    assert.notEqual(config(url).status, 0);
  }
});

test("hosted mode is bounded to test services and selected canaries", () => {
  const run = config("https://arpirbajxbrjbkldteaz.supabase.co", true, "https://mfb-test.mytaillog.com");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /hosted-smoke\|oauth-mfb-exchange/);
  assert.notEqual(config("https://qyhoehgretgrgaxoledy.supabase.co", true, "https://mytaillog.com").status, 0);
  assert.notEqual(config("https://arpirbajxbrjbkldteaz.supabase.co", true, "https://mytaillog.com").status, 0);
});
