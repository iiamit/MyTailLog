// ===========================================================================
// Content-Security-Policy — single source of truth.
//
// Extracted from next.config so it's testable (test/csp.test.mjs) and so the
// CSP can't silently drift from the external resources the client actually
// loads. That drift is exactly what broke PDF upload (PR #5): the CSP blocked
// the pdf.js worker's CDN URL. The pdf.js worker is now self-hosted
// (public/pdf.worker.min.mjs → worker-src 'self'); the only remaining external
// scripts are the camera-scanner libs below.
//
// RULE: if you add a client-side <script>/Worker/fetch to a new external origin,
// add it here AND the test will hold you to it. If you TIGHTEN this (drop
// 'unsafe-inline'/'unsafe-eval', etc.), run the CSP test + a real upload/scan
// smoke test first.
// ===========================================================================

/** External origins loaded via <script> by client code. Empty, deliberately. */
export const SCRIPT_CDN_ORIGINS = [];

/** Where browsers send CSP violation reports (src/app/api/csp-report). */
export const CSP_REPORT_PATH = "/api/csp-report";
/** The Reporting-Endpoints header value that names the `report-to` group used below. */
export const REPORTING_ENDPOINTS = `csp-endpoint="${CSP_REPORT_PATH}"`;

/**
 * Routes that serve stored user bytes (lib/userFile.ts) send their own sandboxed CSP. A CSP set by next.config or
 * the proxy would take its place (Next keeps a header already on the response and drops the route's copy), so these
 * paths get no page CSP from either. Covered by test/csp.test.mjs.
 */
export const FILE_ROUTE_RE =
  /^\/(?:r\/[^/]+\/(?:page|doc)\/|m\/[^/]+\/photo\/|api\/(?:document\/|page\/[^/]+\/image(?:\/|$)|aircraft\/[^/]+\/(?:blob(?:\/|$)|inbox\/[^/]+\/file(?:\/|$)|squawk-photos\/)))/;

/**
 * Build the CSP header value for the given Supabase host.
 *
 * `nonce` (pages, set per request by src/proxy.ts): script-src trusts only scripts that carry this request's nonce,
 * and scripts they load ('strict-dynamic'). Next reads the nonce back from the request's CSP header and stamps it
 * on its own inline and chunk scripts. 'self' and 'unsafe-inline' stay only as the fallback for browsers without
 * CSP3; a browser that understands nonces ignores both. Without a nonce (API JSON, static files) the old policy
 * applies: nothing there renders HTML that runs script.
 *
 * `dev` keeps 'unsafe-eval' in script-src. It is NOT wanted in production —
 * OpenCV.js was the only thing that needed it and it is gone — but Next's dev
 * server compiles modules through eval() for hot reload, and this header is
 * applied in dev too, so dropping it unconditionally breaks `next dev` while
 * looking like a pure hardening win. Production gets the tighter policy.
 *
 * `broadFormAction` widens form-action to any https target (plus loopback for
 * local dev clients). This is required ONLY on the OAuth consent flow, whose
 * form POSTs redirect all the way out to the OAuth *client's* registered
 * redirect URI — browsers enforce form-action across the whole redirect chain.
 * Everywhere else form-action stays 'self' so an injected <form action="https://
 * evil"> can't exfiltrate autofilled fields (email, secrets, pasted API keys).
 * The real redirect_uri authorization boundary is oidc-provider's server-side
 * allowlist check; this only unblocks the browser navigation on /oauth/consent.
 *
 * img-src names the hosts images really come from: this origin (every user image is served through an app route),
 * data:/blob: (thumbnails drawn in the browser) and the Supabase project. An open `https:` would let injected
 * markup send data out through an image URL.
 *
 * `report` adds report-to (CSP3) and report-uri (older browsers) pointing at CSP_REPORT_PATH.
 */
export function buildCsp(supabaseHost, { broadFormAction = false, dev = false, nonce = null, report = false } = {}) {
  const local = supabaseHost === "127.0.0.1:54321";
  const origin = `${local ? "http" : "https"}://${supabaseHost}`;
  const formAction = broadFormAction
    ? "form-action 'self' https: http://localhost:* http://127.0.0.1:*"
    : "form-action 'self'";
  if (nonce != null && !/^[A-Za-z0-9+/_-]{16,64}={0,2}$/.test(nonce)) throw new Error("CSP nonce must be base64, 16-64 characters");
  const eval_ = dev ? " 'unsafe-eval'" : "";
  const scriptSrc = nonce
    ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-inline'${eval_}`
    : // 'unsafe-inline' remains here only where no nonce is set (no page HTML is served on these paths).
      `script-src 'self' 'unsafe-inline'${eval_} ${SCRIPT_CDN_ORIGINS.join(" ")}`.trim();
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    `img-src 'self' data: blob: ${origin}`,
    "style-src 'self' 'unsafe-inline'",
    scriptSrc,
    // pdf.js worker is self-hosted (same origin); blob: covers pdf.js fallbacks.
    "worker-src 'self' blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${origin} ${local ? "ws" : "wss"}://${supabaseHost}`,
    formAction,
    ...(report ? [`report-uri ${CSP_REPORT_PATH}`, "report-to csp-endpoint"] : []),
  ].join("; ");
}

/** The per-request page CSP the proxy sets: the consent flow's broad form-action, everything else the default. */
export function pageCsp(pathname, supabaseHost, { nonce, dev = false }) {
  return buildCsp(supabaseHost, { broadFormAction: pathname.startsWith("/oauth/consent"), dev, nonce, report: true });
}

/** The Supabase host for the CSP, from the public URL (a wildcard when it is not configured, as in a bare build). */
export function supabaseHostOf(url) {
  return url ? new URL(url).host : "*.supabase.co";
}

/**
 * next.config.mjs `headers()` sources that get the static CSP: exactly the paths src/proxy.ts does not run on (its
 * matcher skips /api, /_next assets and static files), minus the user-file routes under /api. test/csp.test.mjs
 * checks the two sets against each other with Next's own path matcher.
 */
export const STATIC_CSP_SOURCES = [
  "/api/:path((?!document/|page/[^/]+/image|aircraft/[^/]+/blob|aircraft/[^/]+/inbox/[^/]+/file|aircraft/[^/]+/squawk-photos/).*)",
  "/_next/static/:path*",
  "/_next/image",
  "/favicon.ico",
  "/sw.js",
  "/manifest.webmanifest",
  // String.raw keeps the backslash: in a plain string "\." is just "." and "/m/<token>png" would match.
  String.raw`/:file(.*\.(?:svg|png|jpg|jpeg|gif|webp))`,
];
