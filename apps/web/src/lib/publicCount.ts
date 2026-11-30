// GRO-10: home page to create-account clicks per visit, counted on our own server (migration 0200). Two daily totals,
// no identifiers and no tracking script. Prefetches and obvious robots aren't visits, so they don't count.

import { clientIp } from "@/lib/clientIp";
import { createHash } from "node:crypto";
import { ipHashSalt } from "@/lib/crypto";
import { hit } from "@/lib/rateLimit";

export type PublicMetric = "home_view" | "home_create_click";

/** The home page's create-account buttons for a signed-out visitor go through this counting redirect. */
export const HOME_CREATE_HREF = "/api/cta/create-account?from=home";
export const CREATE_ACCOUNT_PATH = "/login?mode=create";

const ROBOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|lighthouse|headless|curl|wget|python|httpclient|okhttp|go-http|java\//i;

type HeaderBag = { get(name: string): string | null };

/** A person loading the page: a user agent that isn't a robot, and not a router or browser prefetch. */
export function isCountableVisit(h: HeaderBag): boolean {
  const ua = h.get("user-agent") ?? "";
  if (!ua || ROBOT.test(ua)) return false;
  if (h.get("next-router-prefetch") != null) return false;
  if (/prefetch|prerender/i.test(`${h.get("purpose") ?? ""} ${h.get("sec-purpose") ?? ""} ${h.get("x-purpose") ?? ""}`)) return false;
  return true;
}

/**
 * How many of each metric one visitor can add per minute. A real person clicks create-account once and loads home a
 * few times; anything beyond that is a reload loop or a script, and still gets the page, just not the count.
 */
export const COUNT_RATE: Record<PublicMetric, number> = { home_create_click: 1, home_view: 3 };

/** The visitor as the rate limit sees them: the trusted X-Forwarded-For hop (lib/clientIp.ts), hashed with a per-day salt, never stored. */
function visitorKey(h: HeaderBag, now: Date): string {
  const ip = clientIp(h);
  if (!ip) return "unknown";
  return createHash("sha256").update(`${ip}|${now.toISOString().slice(0, 10)}|${ipHashSalt()}`).digest("hex").slice(0, 32);
}

/** Whether this request adds to `metric`: a countable visit, within the visitor's per-minute allowance. */
export function shouldCount(h: HeaderBag, metric: PublicMetric, now = new Date()): boolean {
  if (!isCountableVisit(h)) return false;
  return hit(`count:${metric}:${visitorKey(h, now)}`, COUNT_RATE[metric], 60_000, now.getTime()) === null;
}

type Rpc = { rpc(fn: "bump_public_count", args: { p_metric: PublicMetric }): PromiseLike<{ error: { message: string } | null }> };

/** Adds one to today's total. Never throws: a counting failure must not cost the visitor the page. */
export async function bumpPublicCount(db: Rpc, metric: PublicMetric): Promise<void> {
  try {
    const { error } = await db.rpc("bump_public_count", { p_metric: metric });
    if (error) console.error("public count:", metric, error.message);
  } catch (e) {
    console.error("public count:", metric, e);
  }
}

/**
 * The counting redirect behind HOME_CREATE_HREF: schedules the count (after the response, so the click is never slowed
 * down), then a 303 to account creation. Unknown sources, robots and repeat clicks within the visitor's allowance
 * (COUNT_RATE) still get the redirect; they aren't counted.
 */
export function createAccountRedirect(request: Request, schedule: (task: () => Promise<void>) => void, db: () => Rpc): Response {
  const from = new URL(request.url).searchParams.get("from");
  if (from === "home" && shouldCount(request.headers, "home_create_click")) schedule(() => bumpPublicCount(db(), "home_create_click"));
  return new Response(null, {
    status: 303,
    headers: { Location: CREATE_ACCOUNT_PATH, "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}

/** Clicks per view for the admin table, to two decimals; a dash when there were no views. */
export const clicksPerView = (views: number, clicks: number) => (Number(views) > 0 ? (Number(clicks) / Number(views)).toFixed(2) : "–");
