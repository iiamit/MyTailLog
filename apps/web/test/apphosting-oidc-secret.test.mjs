// PEN-07: OIDC_COOKIE_SECRET is required (no ENCRYPTION_KEY fallback), so a
// deploy whose App Hosting config doesn't map it serves 503 on /api/oidc/*.
// Each config must either map it, or still carry the commented mapping under
// the explicit RELEASE GATE marker the owner removes when uncommenting it. A
// config that drops both (the mapping lost in an edit) fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const CONFIGS = [
  { file: "apphosting.yaml", secret: "OIDC_COOKIE_SECRET" },
  { file: "apphosting.mfb_test.yaml", secret: "MFB_TEST_OIDC_COOKIE_SECRET" },
];

for (const { file, secret } of CONFIGS) {
  test(`${file} maps OIDC_COOKIE_SECRET, or still shows the release gate`, () => {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
    const mapped = new RegExp(`^\\s*- variable: OIDC_COOKIE_SECRET\\n\\s*secret: ${secret}\\s*$`, "m").test(text);
    const gated =
      text.includes("RELEASE GATE (PEN-07)") &&
      new RegExp(`^\\s*# - variable: OIDC_COOKIE_SECRET\\n\\s*#\\s+secret: ${secret}\\s*$`, "m").test(text);
    assert.ok(mapped || gated, `${file}: map OIDC_COOKIE_SECRET to the ${secret} secret`);
    assert.ok(!(mapped && text.includes("RELEASE GATE (PEN-07)")), `${file}: the mapping is live, delete the RELEASE GATE note`);
  });
}
