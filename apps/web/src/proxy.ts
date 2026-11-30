import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";
import { FILE_ROUTE_RE, REPORTING_ENDPOINTS, pageCsp, supabaseHostOf } from "../csp.config.mjs";
import { mechanicLinkGate } from "@/lib/publicLinkGate";

/** 128 random bits, base64: a fresh script nonce for every request. */
export function newNonce(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
}

/**
 * The page CSP for this request, or null on the routes that serve user files (they send their own sandboxed CSP).
 * Setting it on the request is what lets Next stamp the nonce on its own scripts; setting it on the response is what
 * the browser enforces.
 */
export function applyCsp(request: NextRequest, nonce: string): string | null {
  const { pathname } = request.nextUrl;
  if (FILE_ROUTE_RE.test(pathname)) return null;
  const csp = pageCsp(pathname, supabaseHostOf(process.env.NEXT_PUBLIC_SUPABASE_URL), {
    nonce,
    dev: process.env.NODE_ENV !== "production",
  });
  request.headers.set("x-nonce", nonce);
  request.headers.set("content-security-policy", csp);
  return csp;
}

function withCsp<T extends Response>(response: T, csp: string | null): T {
  if (csp) {
    response.headers.set("Content-Security-Policy", csp);
    response.headers.set("Reporting-Endpoints", REPORTING_ENDPOINTS);
  }
  return response;
}

// Next 16 renamed `middleware` → `proxy` (nodejs runtime; edge not supported).
// Refreshes the Supabase auth session cookie, sets the per-request CSP nonce, and answers ended or rate-limited
// mechanic links (/m/<token>) before the page renders.
export async function proxy(request: NextRequest) {
  const csp = applyCsp(request, newNonce());
  const gate = await mechanicLinkGate(request);
  if (gate) return withCsp(new NextResponse(gate.body, { status: gate.status, headers: gate.headers }), csp);
  return withCsp(await updateSession(request), csp);
}

export const config = {
  // Run on page navigations only — refresh the auth cookie + redirect
  // unauthenticated users. Excludes static assets, the service worker, AND
  // `/api/*`: route handlers do their own auth, and routing them through the
  // proxy caps their request body at Next's proxy limit (~10 MB), which
  // truncated large uploads (a 20 MB manual → the Records Vault / oil-report
  // import). Skipping the proxy lets those routes receive the full body.
  // next.config.mjs gives exactly these skipped paths the static CSP (STATIC_CSP_SOURCES; test/csp.test.mjs).
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|sw.js|manifest.webmanifest|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
