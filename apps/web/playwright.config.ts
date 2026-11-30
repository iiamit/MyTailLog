import { defineConfig, devices } from "@playwright/test";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";

// A throwaway RS256 signing key for the OAuth provider (OIDC_JWKS) — ephemeral
// per test run, so no key material is committed.
function testJwks(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = privateKey.export({ format: "jwk" });
  return JSON.stringify({ keys: [{ ...jwk, use: "sig", alg: "RS256", kid: randomUUID() }] });
}

// E2E harness (Phase 0). Runs the real app in Chromium against the dedicated
// local Supabase stack (or the bounded hosted canary) — see docs/e2e-regression-plan.md.
//
// Env:
//   E2E_BASE_URL            point at an already-running app (skips webServer)
//   TEST_SUPABASE_URL/_ANON_KEY/_SECRET_KEY   local stack or dedicated TEST (NOT prod)
//   TEST_USER_EMAIL/_PASSWORD                 the harness account (auth.setup.ts)
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const hosted = process.env.E2E_HOSTED_SMOKE === "1";
const databaseURL = process.env.TEST_SUPABASE_URL;
if (hosted) {
  if (databaseURL !== "https://arpirbajxbrjbkldteaz.supabase.co" || baseURL !== "https://mfb-test.mytaillog.com") {
    throw new Error("Hosted smoke requires the dedicated TEST database and deployed test website");
  }
} else if ((databaseURL && databaseURL !== "http://127.0.0.1:54321") ||
  !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname) || new URL(baseURL).protocol !== "http:") {
  throw new Error("Full browser regressions require local Supabase; use E2E_HOSTED_SMOKE=1 for bounded hosted checks");
}

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  // Fixtures mutate the same harness account within a run; keep browser writes ordered.
  workers: process.env.CI ? 1 : undefined,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // The JSON report feeds e2e.yml's job-summary failure report (scripts/e2e-failure-report.mjs).
  // It lives outside test-results/ and playwright-report/, which Playwright clears.
  reporter: process.env.CI
    ? [["github"], ["html", { open: "never" }], ["json", { outputFile: "e2e-results/results.json" }]]
    : "list",
  timeout: 30_000,
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    {
      name: "chromium",
      ...(hosted ? {
        testMatch: /(?:hosted-smoke|oauth-mfb-exchange)\.spec\.ts$/,
        grep: /deployed services|MyFlightBook full OAuth exchange/,
      } : {}),
      use: { ...devices["Desktop Chrome"], storageState: "e2e/.auth/user.json" },
      dependencies: ["setup"],
    },
  ],
  // When E2E_BASE_URL is set we assume the app is already running (e.g. a
  // deployed preview). Otherwise build + start it locally with the TEST env.
  // NEXT_PUBLIC_* are baked at build time, so the build must see them here.
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: "npm run build && npm run start",
        url: "http://localhost:3000",
        reuseExistingServer: !process.env.CI,
        timeout: 240_000,
        env: {
          UI_V2_DEFAULT: process.env.UI_V2_DEFAULT ?? "off",
          NEXT_PUBLIC_SUPABASE_URL: process.env.TEST_SUPABASE_URL ?? "",
          NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.TEST_SUPABASE_ANON_KEY ?? "",
          SUPABASE_SECRET_KEY: process.env.TEST_SUPABASE_SECRET_KEY ?? "",
          STORAGE_BACKEND: "supabase",
          NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
          // Sharing tests exercise the unsent-email notice without sending mail.
          RESEND_API_KEY: "",
          ENCRYPTION_KEY: process.env.TEST_ENCRYPTION_KEY ?? "e2e-test-encryption-key",
          // A dummy key makes the AI UI render (extractionConfigured); E2E_STUB_AI
          // makes getAnthropic return canned responses so no real calls are made.
          ANTHROPIC_API_KEY: "e2e-stub-key",
          E2E_STUB_AI: "1",
          // Stubbed calls still use the test DB ledger; keep prior CI runs from exhausting its quotas.
          AI_SHARED_USER_DAILY_CALLS: "100000",
          AI_SHARED_DAILY_USD: "0",
          // ADS-B needs no stub: the OpenSky fetch moved out of the app entirely
          // (to .github/workflows/adsb-sweep.yml), so adsb.spec.ts drives the
          // real /api/cron/adsb endpoints directly and never touches the live
          // API or its shared credit bucket.
          // And again for cloud backups: E2E_STUB_DROPBOX swaps the Dropbox
          // transport for an in-process fake SERVER that refuses everything the
          // live API refuses (bad token, wrong offset, closed session, malformed
          // path, oversized call). Set here ONLY — never in prod/apphosting.yaml,
          // so CI can never touch a real Dropbox account.
          E2E_STUB_DROPBOX: "1",
          // Google Drive the same way: E2E_STUB_GDRIVE swaps the transport for
          // an in-process fake SERVER that refuses what Google refuses (bad
          // token, a non-final request leaving the total off a 256 KB boundary,
          // a Content-Range that disagrees with the session offset → 308 + the
          // true Range, an expired/unknown session → 404, an unknown parent
          // folder → 404). Set here ONLY — never in prod/apphosting.yaml, so CI
          // can never touch a real Google account.
          E2E_STUB_GDRIVE: "1",
          CRON_SECRET: "e2e-cron-secret",
          // OAuth provider signing keys (see e2e/oauth.spec.ts).
          OIDC_JWKS: process.env.TEST_OIDC_JWKS ?? testJwks(),
          // Dedicated cookie-signing secret (required; must differ from ENCRYPTION_KEY). Throwaway per run.
          OIDC_COOKIE_SECRET: process.env.TEST_OIDC_COOKIE_SECRET ?? randomBytes(32).toString("base64"),
        },
      },
});
