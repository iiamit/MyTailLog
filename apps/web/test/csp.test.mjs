// Guards the class of regression that broke PDF upload (PR #5): the CSP drifting
// out of sync with the external resources the client actually loads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { buildCsp, pageCsp, SCRIPT_CDN_ORIGINS, STATIC_CSP_SOURCES, FILE_ROUTE_RE, CSP_REPORT_PATH, REPORTING_ENDPOINTS } from "../csp.config.mjs";

const require = createRequire(import.meta.url);
// Next matches next.config `headers()` sources and the proxy matcher with its bundled path-to-regexp.
const { pathToRegexp } = require("next/dist/compiled/path-to-regexp");

const root = new URL("../", import.meta.url);

function directivesOf(csp) {
  return Object.fromEntries(
    csp
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name, ...vals] = d.split(/\s+/);
        return [name, vals];
      }),
  );
}

const d = directivesOf(buildCsp("db.example.supabase.co"));

test("CSP declares worker-src including 'self' (pdf.js worker is self-hosted)", () => {
  // worker-src does NOT inherit from script-src — if it's missing, a Worker
  // falls back to script-src and a same-origin worker can be blocked.
  assert.ok(d["worker-src"], "worker-src directive is missing");
  assert.ok(d["worker-src"].includes("'self'"), "worker-src must allow 'self'");
});

test("CSP script-src allows every declared external script origin", () => {
  for (const origin of SCRIPT_CDN_ORIGINS) {
    assert.ok(
      d["script-src"].includes(origin),
      `script-src is missing ${origin} — the scanner script will be CSP-blocked`,
    );
  }
});

test("CSP connect-src allows the Supabase host", () => {
  assert.ok(
    (d["connect-src"] ?? []).some((v) => v.includes("supabase")),
    "connect-src must allow the Supabase host",
  );
});

test("CSP locks down the dangerous defaults", () => {
  assert.deepEqual(d["object-src"], ["'none'"]);
  assert.deepEqual(d["frame-ancestors"], ["'none'"]);
  assert.deepEqual(d["base-uri"], ["'self'"]);
});

test("form-action is 'self' by default, broadened only for the consent flow", () => {
  // Default (every page but /oauth/consent): no external form target, so an
  // injected <form action="https://evil"> can't exfiltrate autofilled fields.
  assert.deepEqual(d["form-action"], ["'self'"]);
  // Consent flow must POST out to a client's registered redirect URI.
  const broad = directivesOf(buildCsp("db.example.supabase.co", { broadFormAction: true }));
  assert.ok(broad["form-action"].includes("https:"), "consent CSP must allow https form targets");
});

// The core guard: every external script/worker URL the client loaders reference
// must be permitted by the CSP. Add a new CDN dependency without allowlisting it
// and this fails — which is exactly what shipped broken before.
test("every external URL in the client script loaders is allowed by the CSP", () => {
  const loaders = ["src/lib/capture/importFiles.ts"];
  const allowed = new Set(SCRIPT_CDN_ORIGINS);
  for (const file of loaders) {
    const src = readFileSync(new URL(file, root), "utf8");
    // Only URLs used as string values (script/worker sources), not comment links.
    for (const m of src.matchAll(/["'`](https:\/\/[^"'`\s]+)["'`]/g)) {
      const origin = new URL(m[1]).origin;
      assert.ok(
        allowed.has(origin),
        `${file} loads ${origin} but the CSP doesn't allow it — add it to SCRIPT_CDN_ORIGINS or self-host it`,
      );
    }
  }
});

// 'unsafe-eval' was only ever there for OpenCV.js, which capture no longer uses.
// It is gone from production — but hot reload compiles modules through eval()
// and these headers apply in dev too, so dev keeps it. Dropping it everywhere
// looks like a pure hardening win and quietly breaks `next dev`.
test("script-src drops 'unsafe-eval' in production and keeps it in dev", () => {
  const prod = directivesOf(buildCsp("db.example.supabase.co"));
  assert.ok(!prod["script-src"].includes("'unsafe-eval'"), "production must not allow eval");
  assert.ok(prod["script-src"].includes("'self'"));
  // The nonce-free policy is for paths that serve no page HTML (API JSON, assets).
  assert.ok(prod["script-src"].includes("'unsafe-inline'"));

  const dev = directivesOf(buildCsp("db.example.supabase.co", { dev: true }));
  assert.ok(dev["script-src"].includes("'unsafe-eval'"), "dev needs eval for hot reload");
});

test("the consent CSP is tightened the same way", () => {
  // /oauth/consent gets its own header; it must not silently keep eval.
  const consent = directivesOf(buildCsp("db.example.supabase.co", { broadFormAction: true }));
  assert.ok(!consent["script-src"].includes("'unsafe-eval'"));
});

test("only the exact local Supabase endpoint permits loopback HTTP and WebSocket", () => {
  const local = directivesOf(buildCsp("127.0.0.1:54321"));
  assert.ok(local["connect-src"].includes("http://127.0.0.1:54321"));
  assert.ok(local["connect-src"].includes("ws://127.0.0.1:54321"));
  assert.ok(local["img-src"].includes("http://127.0.0.1:54321"));
  for (const host of ["db.example.supabase.co", "127.0.0.1.evil.example:54321"]) {
    assert.ok(directivesOf(buildCsp(host))["connect-src"].every(v => !v.startsWith("http:") && !v.startsWith("ws:")));
  }
});

// PEN-05: pages get a per-request nonce with 'strict-dynamic' from src/proxy.ts.
const NONCE = "q6Yp2m1M3Yb0eVg4mXcD1w==";

test("the page CSP trusts scripts by nonce with strict-dynamic, not by inline", () => {
  const page = directivesOf(pageCsp("/hangar", "db.example.supabase.co", { nonce: NONCE }));
  const script = page["script-src"];
  assert.ok(script.includes(`'nonce-${NONCE}'`), "script-src must carry this request's nonce");
  assert.ok(script.includes("'strict-dynamic'"), "scripts loaded by nonced scripts are trusted through strict-dynamic");
  // 'unsafe-inline' is only the fallback for pre-CSP3 browsers: with a nonce present, a CSP3 browser ignores it.
  // It must never appear without the nonce beside it.
  assert.ok(script.indexOf(`'nonce-${NONCE}'`) >= 0 && script.includes("'unsafe-inline'"));
  assert.ok(!script.includes("'unsafe-eval'"));
  assert.ok(!script.includes("https:"), "no scheme-wide script source");
  assert.deepEqual(page["form-action"], ["'self'"]);
});

test("the consent page CSP keeps the broad form-action and the nonce", () => {
  const consent = directivesOf(pageCsp("/oauth/consent/abc", "db.example.supabase.co", { nonce: NONCE }));
  assert.ok(consent["form-action"].includes("https:"));
  assert.ok(consent["script-src"].includes(`'nonce-${NONCE}'`));
});

test("a malformed nonce is refused rather than written into the header", () => {
  assert.throws(() => buildCsp("db.example.supabase.co", { nonce: "x'; script-src *" }));
  assert.throws(() => buildCsp("db.example.supabase.co", { nonce: "short" }));
});

test("img-src names its hosts instead of any https URL", () => {
  for (const csp of [buildCsp("db.example.supabase.co"), pageCsp("/", "db.example.supabase.co", { nonce: NONCE })]) {
    const img = directivesOf(csp)["img-src"];
    assert.ok(!img.includes("https:"), "img-src https: is an exfiltration channel");
    assert.ok(!img.includes("*"));
    assert.deepEqual(img, ["'self'", "data:", "blob:", "https://db.example.supabase.co"]);
  }
});

test("page CSP reports violations through report-to and report-uri", () => {
  const page = directivesOf(pageCsp("/", "db.example.supabase.co", { nonce: NONCE }));
  assert.deepEqual(page["report-to"], ["csp-endpoint"]);
  assert.deepEqual(page["report-uri"], [CSP_REPORT_PATH]);
  assert.equal(REPORTING_ENDPOINTS, `csp-endpoint="${CSP_REPORT_PATH}"`);
});

test("the proxy sets the nonce CSP on the request (for Next) and the response (for the browser)", () => {
  const proxy = readFileSync(new URL("src/proxy.ts", root), "utf8");
  assert.match(proxy, /request\.headers\.set\("content-security-policy", csp\)/);
  assert.match(proxy, /response\.headers\.set\("Content-Security-Policy", csp\)/);
  assert.match(proxy, /getRandomValues\(new Uint8Array\(16\)\)/, "128-bit nonce per request");
});

// The static CSP (next.config) and the nonce CSP (proxy) must cover every path exactly once, and neither may touch
// the user-file routes: Next keeps the first CSP on a response, so either would replace the files' sandbox CSP.
const proxySource = readFileSync(new URL("src/proxy.ts", root), "utf8");
// The matcher is a TS string literal: JSON.parse reads its escapes the same way.
const matcher = JSON.parse(`"${/matcher: \[\s*"([^"]+)"/.exec(proxySource)[1]}"`);
const proxyRe = pathToRegexp(matcher, [], { delimiter: "/" });
const staticRes = STATIC_CSP_SOURCES.map((s) => pathToRegexp(s, [], { delimiter: "/" }));
const runsProxy = (p) => proxyRe.test(p);
const getsStatic = (p) => staticRes.some((re) => re.test(p));

test("every path gets exactly one CSP source: the proxy's nonce CSP or the static one", () => {
  const pages = [
    "/", "/hangar", "/v2/aircraft/1/status", "/r/tok", "/m/tok", "/oauth/consent/x", "/login", "/pdf.worker.min.mjs",
    // Tokens and slugs that merely end in an image extension's letters are pages, not static files.
    "/m/abcpng", "/r/tokensvg", "/guides/how-to-read-a-jpeg",
  ];
  const statics = ["/api/aircraft/1/expenses", "/api/csp-report", "/api/oidc/token", "/_next/static/chunks/a.js", "/_next/image", "/favicon.ico", "/sw.js", "/manifest.webmanifest", "/brand/badge.svg", "/x/y.png"];
  for (const p of pages) {
    assert.ok(runsProxy(p), `${p} should run the proxy`);
    assert.ok(!getsStatic(p), `${p} would get a second (static) CSP`);
  }
  for (const p of statics) {
    assert.ok(!runsProxy(p), `${p} should skip the proxy`);
    assert.ok(getsStatic(p), `${p} has no CSP`);
  }
});

test("the user-file routes get neither page CSP, so their sandbox CSP is the one sent", () => {
  const files = [
    "/api/document/6f1c2b9e-0000-4000-8000-000000000001",
    "/api/page/6f1c2b9e-0000-4000-8000-000000000001/image",
    "/api/aircraft/a/blob",
    "/api/aircraft/a/inbox/i/file",
    "/api/aircraft/a/squawk-photos/p",
    "/r/tok/page/p",
    "/r/tok/doc/d",
    "/m/tok/photo/p",
  ];
  for (const p of files) {
    assert.ok(FILE_ROUTE_RE.test(p), `${p} should be a file route`);
    assert.ok(!getsStatic(p), `${p} would get the static CSP over its sandbox CSP`);
  }
  for (const p of ["/r/tok", "/r/tok/summary", "/m/tok", "/api/aircraft/a/documents", "/hangar"]) {
    assert.ok(!FILE_ROUTE_RE.test(p), `${p} is not a file route`);
  }
});

test("next.config sends no CSP outside the static sources and sends the mechanic link privacy headers", async () => {
  const config = readFileSync(new URL("next.config.mjs", root), "utf8");
  assert.ok(!/source: "\/\(\(\?!oauth\/consent\)\.\*\)"/.test(config), "the old catch-all CSP source is gone");
  assert.match(config, /source: "\/m\/:path\*"[\s\S]{0,200}no-referrer[\s\S]{0,120}noindex, nofollow/);
});
