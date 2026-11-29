import { createHash } from "node:crypto";
import { clientIp } from "@/lib/clientIp";
import { hitShared, type RateRpc } from "@/lib/rateLimit";
import { createServiceClient } from "@/lib/supabase/service";
import { openLink } from "@/lib/mechanicLink";

// ===========================================================================
// The gate in front of the account-free mechanic link (/m/<token>, 09 §4.12-4.14), run by src/proxy.ts before the page
// renders: a shared per-visitor rate limit, then the link itself. An ended link (revoked, past its end date, or never
// issued) answers 410 Gone with one identical page, so the answer says nothing about which. A page component can't
// set a status other than 404, which is why this lives in the proxy. /m/<token>/photo/* runs its own, higher limit in
// its route handler.
// ===========================================================================

type HeaderBag = { get(name: string): string | null };

/** 09 §4.14: requests per visitor per minute across every mechanic link, as for record rooms. */
export const LINK_VIEW_RATE = 120;
const PAGE_RE = /^\/m\/([^/]+)\/?$/;

/** The visitor's key for the counter: their IP hashed with a per-day salt and the server secret, never the IP. */
export function visitorKey(ip: string | null, now = new Date()): string {
  if (!ip) return "unknown";
  return createHash("sha256").update(`${ip}|${now.toISOString().slice(0, 10)}|${process.env.ENCRYPTION_KEY ?? ""}`).digest("hex").slice(0, 32);
}

const serviceRpc = (): RateRpc => createServiceClient() as unknown as RateRpc;

/** Seconds to wait when this visitor has made too many /m/* requests this minute, else null. */
export function mechanicLinkRateLimited(h: HeaderBag, db: () => RateRpc = serviceRpc): Promise<number | null> {
  return hitShared(`mlink:${visitorKey(clientIp(h))}`, LINK_VIEW_RATE, 60_000, db);
}

/**
 * Photo requests per visitor per minute. Photos get their own bucket: a link's page loads one thumbnail per squawk
 * photo (up to 20 squawks with several photos each), which must not use up the page's 120 or 429 the page itself.
 */
export const LINK_PHOTO_RATE = 600;

/** Seconds to wait when this visitor has fetched too many /m/<token>/photo/* files this minute, else null. */
export function mechanicLinkPhotoRateLimited(h: HeaderBag, db: () => RateRpc = serviceRpc): Promise<number | null> {
  return hitShared(`mlink-photo:${visitorKey(clientIp(h))}`, LINK_PHOTO_RATE, 60_000, db);
}

/** Headers every gate answer carries: the token in the URL never leaks in a Referer, and nothing here is indexed. */
const PRIVATE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
};

const page = (title: string, line: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<meta name="robots" content="noindex, nofollow"><title>${title} · MyTailLog</title></head>` +
  `<body style="margin:0;font-family:system-ui,sans-serif;background:#f4f1ea;color:#1d1b16">` +
  `<main style="max-width:560px;margin:0 auto;padding:64px 16px"><div style="background:#fffdf8;border-radius:12px;padding:40px 32px;text-align:center">` +
  `<h1 style="font-size:20px;line-height:1.4;margin:0">${line}</h1></div></main></body></html>`;

export const ENDED_PAGE = page("Link ended", "This link has ended. Ask the owner for a new one.");
export const LIMITED_PAGE = page("Too many requests", "Too many requests. Wait a minute, then reload the page.");

export type GateAnswer = { status: number; body: string; headers: Record<string, string> };

export type GateDeps = {
  rateLimited: (h: HeaderBag) => Promise<number | null>;
  isLive: (token: string) => Promise<boolean>;
};

const defaultDeps: GateDeps = {
  rateLimited: (h) => mechanicLinkRateLimited(h),
  isLive: async (token) => !!(await openLink(createServiceClient(), token)),
};

/**
 * The answer for a mechanic link page request that must not render: 429 past the rate limit, 410 when the link has
 * ended. Null for every other path, and for a live link within the limit (the page renders as usual).
 */
export async function mechanicLinkGate(
  request: { nextUrl: { pathname: string }; headers: HeaderBag },
  deps: GateDeps = defaultDeps,
): Promise<GateAnswer | null> {
  const m = PAGE_RE.exec(request.nextUrl.pathname);
  if (!m) return null;
  const wait = await deps.rateLimited(request.headers);
  if (wait) return { status: 429, body: LIMITED_PAGE, headers: { ...PRIVATE_HEADERS, "retry-after": String(wait) } };
  let token: string;
  try {
    token = decodeURIComponent(m[1]);
  } catch {
    return { status: 410, body: ENDED_PAGE, headers: PRIVATE_HEADERS };
  }
  if (!(await deps.isLive(token))) return { status: 410, body: ENDED_PAGE, headers: PRIVATE_HEADERS };
  return null;
}
