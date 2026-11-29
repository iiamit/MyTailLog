// One redirect guard (safeNext) for /auth/callback and the opt-in redirect (W15: no session fixation or open
// redirect through ?next=). Each case is checked the way the redirect is built: resolved against the site origin.
import "./helpers/route-harness";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { safeNext } from "../src/lib/uiV2";
import { GET as callback } from "../src/app/(v1)/auth/callback/route";

const ORIGIN = "https://mytaillog.test";
const HOSTILE = ["//evil.example", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "/\r\n/evil.example", "/x\\..\\..\\", "https://evil.example", "javascript:alert(1)", ""];

test("safeNext: every hostile value falls back, and none would resolve to another host", () => {
  for (const next of HOSTILE) {
    assert.equal(safeNext(next, "/hangar"), "/hangar", JSON.stringify(next));
    assert.equal(new URL(safeNext(next, "/hangar"), ORIGIN).origin, ORIGIN);
  }
});

test("safeNext: in-app paths, with queries and encoded characters, pass unchanged", () => {
  for (const next of ["/hangar", "/aircraft/1/status?tab=due", "/v2/search?q=a%20b", "/profile?identity=linked", "/search?q=oil change"])
    assert.equal(safeNext(next), next);
});

test("/auth/callback: a hostile next never leaves the site, even before the code exchange", async () => {
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
  for (const next of ["/\t/evil.example", "/\\evil.example"]) {
    const url = `${ORIGIN}/auth/callback?error=access_denied&next=${encodeURIComponent(next)}`;
    const res = await callback(new NextRequest(url));
    const location = new URL(res.headers.get("location") ?? "", ORIGIN);
    assert.equal(location.origin, ORIGIN);
    assert.equal(location.pathname, "/login");
  }
  // The identity-link error path still recognises a real /profile next.
  const res = await callback(new NextRequest(`${ORIGIN}/auth/callback?error=x&next=%2Fprofile`));
  assert.equal(new URL(res.headers.get("location") ?? "").pathname, "/profile");
});
