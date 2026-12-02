import { readFileSync } from "node:fs";
import { buildCsp, supabaseHostOf, STATIC_CSP_SOURCES } from "./csp.config.mjs";

// CHANGELOG.md lives at the repo root, OUTSIDE apps/web, so Next's output file
// tracing never ships it — reading it at request time would work in dev and 500
// in production. Inlining it through `env` substitutes it as a string literal at
// build time instead, which needs no dependency and no tracing config. Parsed by
// src/lib/changelog.ts and rendered at /whats-new.
// Note: editing CHANGELOG.md requires a dev-server restart to take effect.
const changelog = readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8");

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Two root layouts, app/(v1) and app/(v2): unmatched URLs render app/global-not-found.tsx, which brings its own <html>.
  experimental: { globalNotFound: true },
  env: { CHANGELOG_MD: changelog },
  // The image optimizer (/_next/image) only serves our own static artwork: imported
  // screenshots (emitted under /_next/static/media) and the store badges in
  // public/brand. Without localPatterns it would fetch ANY same-origin path, so a
  // record-room or API URL (/r/..., /api/...) could feed user-uploaded bytes to
  // sharp. User page images are signed per user and never go through next/image.
  // `search: ""` refuses any query string on the source URL: no next/image caller
  // passes one, and it closes off ?-smuggled paths. Covered by test/image-config.test.mjs.
  images: {
    localPatterns: [
      { pathname: "/_next/static/media/**", search: "" },
      { pathname: "/brand/**", search: "" },
    ],
    dangerouslyAllowSVG: false,
  },
  // oidc-provider resolves token formats via `this.constructor.name`, which Next's
  // server-bundle minification mangles (breaks token issuance with a cryptic
  // "dynamic[...] is not a function"). Keep it external so it's required from
  // node_modules unminified at runtime.
  // @react-pdf/renderer (server-side summary and dossier PDFs) loads its layout engine as WebAssembly; keep it a
  // plain runtime import rather than bundling it.
  // PDF.js resolves its Node worker relative to pdf.mjs; bundling moves that import away from the worker.
  serverExternalPackages: ["oidc-provider", "@react-pdf/renderer", "pdfjs-dist"],
  // The PDF fonts are read from disk at request time (src/lib/pdf/render.tsx), and pdfkit requires its standard
  // font metrics dynamically (Helvetica.cjs), so tracing must ship both.
  outputFileTracingIncludes: {
    // PDF.js dynamically loads its worker and native DOM polyfills from both server actions and cron.
    "/*": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs", "./node_modules/@napi-rs/canvas*/**"],
    "/api/aircraft/[id]/summary": ["./src/lib/pdf/fonts/*.ttf", "./node_modules/pdfkit/js/standard-fonts/**"],
    "/api/aircraft/[id]/dossier": ["./src/lib/pdf/fonts/*.ttf", "./node_modules/pdfkit/js/standard-fonts/**"],
    "/r/[token]/summary": ["./src/lib/pdf/fonts/*.ttf", "./node_modules/pdfkit/js/standard-fonts/**"],
    "/r/[token]/dossier": ["./src/lib/pdf/fonts/*.ttf", "./node_modules/pdfkit/js/standard-fonts/**"],
    // The social preview cards (src/lib/og.tsx) draw with the same static Libre Franklin cuts.
    "/og.png": ["./src/lib/pdf/fonts/*.ttf"],
    "/ads/[make]/[model]/og.png": ["./src/lib/pdf/fonts/*.ttf"],
    "/guides/[slug]/og.png": ["./src/lib/pdf/fonts/*.ttf"],
  },
  // The capture PWA and service worker are registered client-side (see
  // public/manifest.webmanifest and src/app/capture). Headers below let the
  // manifest and service worker be served with the right scope.
  async headers() {
    // Global security headers. The non-CSP ones can't break the app and are pure hardening and go on every path.
    // The CSP has two homes (csp.config.mjs, tested in test/csp.test.mjs):
    //  - pages: src/proxy.ts sets a per-request nonce CSP (strict-dynamic) on every path the proxy runs on, with the
    //    broad form-action on /oauth/consent only;
    //  - here: the static, nonce-free CSP for the paths the proxy skips (API JSON, /_next assets, static files).
    // The two never overlap (a duplicate CSP header would intersect), and neither covers the routes that serve user
    // files: those send their own sandboxed CSP, which a header set here would replace.
    const supabaseHost = supabaseHostOf(process.env.NEXT_PUBLIC_SUPABASE_URL);
    // Hot reload compiles through eval(), and these headers apply in dev too.
    const dev = process.env.NODE_ENV !== "production";
    const staticCsp = buildCsp(supabaseHost, { dev });
    const securityHeaders = [
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
      {
        key: "Strict-Transport-Security",
        value: "max-age=63072000; includeSubDomains; preload",
      },
    ];
    return [
      { source: "/:path*", headers: securityHeaders },
      ...STATIC_CSP_SOURCES.map((source) => ({ source, headers: [{ key: "Content-Security-Policy", value: staticCsp }] })),
      // Record rooms carry their token in the URL: never leak it in a Referer,
      // and keep the shared pages out of search engines.
      {
        source: "/r/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      // So does a mechanic link (/m): same treatment.
      {
        source: "/m/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      // A transfer claim link carries its token in the URL too (0195).
      {
        source: "/transfer/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
};

export default nextConfig;
