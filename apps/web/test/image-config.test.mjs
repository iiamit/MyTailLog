// Guards the image optimizer allowlist (SEC-01). /_next/image fetches the `url`
// parameter from our own origin and hands the bytes to sharp. Without
// images.localPatterns it accepts ANY same-origin path, so a public record-room
// document (/r/<token>/doc/<id>) or an API route could feed user-uploaded bytes
// to libvips/librsvg. These tests run Next's own request validation against the
// real next.config.mjs.
//
// This test depends on Next internals (next/dist/server/image-optimizer and
// next/dist/shared/lib/image-config). A Next upgrade that moves or changes
// ImageOptimizerCache.validateParams will make it fail loudly; update the
// imports and the validate() call to the new signature, keeping every case.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import nextConfig from "../next.config.mjs";

const require = createRequire(import.meta.url);
const { ImageOptimizerCache } = require("next/dist/server/image-optimizer");
const { imageConfigDefault } = require("next/dist/shared/lib/image-config");

const config = { ...nextConfig, images: { ...imageConfigDefault, ...nextConfig.images } };
const width = String(imageConfigDefault.imageSizes[0]);

/** Next's validation result for GET /_next/image?url=<url>&w=<w>&q=75. */
function validate(url) {
  return ImageOptimizerCache.validateParams({ headers: {} }, { url, w: width, q: "75" }, config, false);
}

test("next.config.mjs restricts the image optimizer to static artwork", () => {
  assert.ok(Array.isArray(nextConfig.images?.localPatterns), "images.localPatterns must be set");
  assert.notEqual(nextConfig.images?.dangerouslyAllowSVG, true);
  for (const { pathname } of nextConfig.images.localPatterns) {
    assert.ok(pathname && pathname !== "**" && pathname !== "/**", `pattern ${pathname} is too broad`);
  }
  for (const pattern of nextConfig.images.localPatterns) {
    assert.equal(pattern.search, "", `pattern ${pattern.pathname} must refuse query strings`);
  }
});

for (const url of [
  "/r/abcdefghijklmnop/doc/0b6f1a4e-1111-4222-8333-444455556666",
  "/r/abcdefghijklmnop/page/0b6f1a4e-1111-4222-8333-444455556666",
  "/m/abcdefghijklmnop/photo/1",
  "/api/aircraft/1/documents/2/file",
  "/api/v1/aircraft",
  "/_next/static/media/../../../r/abcdefghijklmnop/doc/1",
  "/brand/../r/abcdefghijklmnop/doc/1",
  // Percent-encoded dot segments must not escape the allowed prefixes either.
  "/brand/%2e%2e/r/abcdefghijklmnop/doc/1",
  "/brand/.%2e/r/abcdefghijklmnop/doc/1",
  "/brand/%2E%2E/r/abcdefghijklmnop/doc/1",
  "/_next/static/media/%2e%2e/%2e%2e/%2e%2e/r/abcdefghijklmnop/doc/1",
  // A query string on an allowed path is refused (search: ""), so nothing can
  // ride along to the internal fetch.
  "/brand/google-play-badge.png?u=/r/abcdefghijklmnop/doc/1",
  "/_next/static/media/v2-hangar.0f3c2a1b.png?x=1",
]) {
  test(`image optimizer refuses ${url}`, () => {
    assert.equal(validate(url).errorMessage, '"url" parameter is not allowed');
  });
}

for (const url of ["/_next/static/media/v2-hangar.0f3c2a1b.png", "/brand/google-play-badge.png"]) {
  test(`image optimizer still serves ${url}`, () => {
    const result = validate(url);
    assert.equal(result.errorMessage, undefined, result.errorMessage);
    assert.equal(result.href, url);
  });
}
