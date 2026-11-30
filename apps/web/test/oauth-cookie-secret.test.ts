import { test } from "node:test";
import assert from "node:assert/strict";
import { oidcCookieKeys } from "../src/lib/oauth/provider";

const GOOD = "oidc-cookie-secret-0123456789abcdef-0123";
const OTHER = "a-retired-oidc-cookie-secret-0123456789ab";

test("OIDC_COOKIE_SECRET: required, fails closed with a message pointing at the deploy docs", () => {
  assert.throws(() => oidcCookieKeys({}), /OIDC_COOKIE_SECRET is not set.*deploy-prerequisites/);
  assert.throws(() => oidcCookieKeys({ OIDC_COOKIE_SECRET: " , " }), /not set/);
});

test("OIDC_COOKIE_SECRET: never falls back to ENCRYPTION_KEY", () => {
  assert.throws(() => oidcCookieKeys({ ENCRYPTION_KEY: GOOD }), /not set/);
  assert.throws(
    () => oidcCookieKeys({ ENCRYPTION_KEY: GOOD, OIDC_COOKIE_SECRET: GOOD }),
    /must differ from ENCRYPTION_KEY/,
  );
});

test("OIDC_COOKIE_SECRET: a short value is refused without echoing it", () => {
  assert.throws(
    () => oidcCookieKeys({ OIDC_COOKIE_SECRET: "short-secret" }),
    (e: Error) => /at least 32/.test(e.message) && !e.message.includes("short-secret"),
  );
});

test("OIDC_COOKIE_SECRET: comma-separated values rotate, the first one signs", () => {
  assert.deepEqual(oidcCookieKeys({ OIDC_COOKIE_SECRET: `${GOOD}, ${OTHER}` }), [GOOD, OTHER]);
});
