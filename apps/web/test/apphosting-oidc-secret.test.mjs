// PEN-07: OIDC_COOKIE_SECRET is required (no ENCRYPTION_KEY fallback), so a
// deploy whose App Hosting config doesn't map it serves 503 on /api/oidc/*.
// Both deployed configurations must map it; a commented reminder cannot satisfy this gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const CONFIGS = [
  { file: "apphosting.yaml", secret: "OIDC_COOKIE_SECRET" },
  { file: "apphosting.mfb_test.yaml", secret: "MFB_TEST_OIDC_COOKIE_SECRET" },
];

for (const { file, secret } of CONFIGS) {
  test(`${file} maps the required OIDC_COOKIE_SECRET`, () => {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
    const mapped = new RegExp(`^\\s*- variable: OIDC_COOKIE_SECRET\\n\\s*secret: ${secret}\\s*$`, "m").test(text);
    assert.ok(mapped, `${file}: map OIDC_COOKIE_SECRET to the ${secret} secret`);
    assert.ok(!(mapped && text.includes("RELEASE GATE (PEN-07)")), `${file}: the mapping is live, delete the RELEASE GATE note`);
  });
}
