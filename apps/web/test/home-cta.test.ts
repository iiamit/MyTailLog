import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CREATE_ACCOUNT_PATH, HOME_CREATE_HREF, bumpPublicCount, clicksPerView, createAccountRedirect, isCountableVisit, shouldCount, type PublicMetric } from "../src/lib/publicCount";

// GRO-10: the home page leads with the four PRODUCT.md pillars and the first-session promise, drops release-state
// hedging, and counts home → create-account clicks per visit on our own server (migration 0200), with no script.

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const HOME = read("../src/app/(v1)/page.tsx");
const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const hdrs = (o: Record<string, string>) => new Headers(o);

test("home leads with the four PRODUCT.md pillars, in order, and the first-session promise", () => {
  const positioning = read("../../../PRODUCT.md").split("## Positioning")[1].split("\n## ")[0];
  const pillars = [...positioning.matchAll(/^- \*\*(.+?)\.\*\*/gm)].map((m) => m[1]);
  assert.equal(pillars.length, 4);
  let at = -1;
  for (const p of pillars) {
    const i = HOME.indexOf(`["${p}"`);
    assert.ok(i > at, `${p} is a pillar on the home page, in order`);
    at = i;
  }
  assert.match(HOME, /See what&apos;s due before you scan decades of books/);
  // The promise comes before the pillars and the how-it-works steps.
  assert.ok(HOME.indexOf('id="first-h"') < HOME.indexOf('id="pillars-h"'));
  assert.ok(HOME.indexOf('id="pillars-h"') < HOME.indexOf('id="how-h"'));
});

test("home, compare and README carry no release-state hedging; newer screens point to Help", () => {
  for (const [name, text] of [["home", HOME], ["compare", read("../src/app/(v1)/compare/page.tsx")], ["README", read("../../../README.md")]] as const)
    assert.doesNotMatch(text, /coming soon|still upcoming|rollout is|sneak peek/i, name);
  assert.match(HOME, /href="\/help#owner-workspace"/);
  const keeps = HOME.split("const KEEPS")[1].split("];")[0];
  assert.equal((keeps.match(/^\s+\["/gm) ?? []).length, 4, "four things it keeps track of");
});

test("home's create-account buttons go through the counting redirect as plain links, with no tracking script", () => {
  assert.match(HOME, /const start = user \? "\/hangar" : HOME_CREATE_HREF;/);
  assert.equal((HOME.match(/<a href=\{start\}/g) ?? []).length, 2, "both buttons, never prefetched by <Link>");
  assert.doesNotMatch(HOME, /<Link href=\{start\}/);
  assert.match(HOME, /bumpPublicCount\(createServiceClient\(\), "home_view"\)/);
  assert.doesNotMatch(HOME, /<script[^>]+src=/);
  assert.equal(HOME_CREATE_HREF, "/api/cta/create-account?from=home");
});

test("a visit is a person loading the page: no robots, no prefetches", () => {
  assert.equal(isCountableVisit(hdrs({ "user-agent": BROWSER })), true);
  assert.equal(isCountableVisit(hdrs({})), false, "no user agent");
  for (const ua of ["Googlebot/2.1", "Mozilla/5.0 (compatible; bingbot/2.0)", "curl/8.4.0", "facebookexternalhit/1.1", "HeadlessChrome/120", "python-requests/2.31"])
    assert.equal(isCountableVisit(hdrs({ "user-agent": ua })), false, ua);
  assert.equal(isCountableVisit(hdrs({ "user-agent": BROWSER, "next-router-prefetch": "1" })), false);
  assert.equal(isCountableVisit(hdrs({ "user-agent": BROWSER, purpose: "prefetch" })), false);
  assert.equal(isCountableVisit(hdrs({ "user-agent": BROWSER, "sec-purpose": "prefetch;prerender" })), false);
});

function harness(error: { message: string } | null = null) {
  const calls: PublicMetric[] = [];
  const scheduled: (() => Promise<void>)[] = [];
  const db = { rpc: (fn: "bump_public_count", args: { p_metric: PublicMetric }) => { assert.equal(fn, "bump_public_count"); calls.push(args.p_metric); return Promise.resolve({ error }); } };
  return { calls, scheduled, db, schedule: (t: () => Promise<void>) => void scheduled.push(t) };
}

test("the redirect counts a home click after responding, then 303s to account creation", async () => {
  const h = harness();
  const res = createAccountRedirect(new Request("https://mytaillog.com/api/cta/create-account?from=home", { headers: { "user-agent": BROWSER, "x-forwarded-for": "198.51.100.7" } }), h.schedule, () => h.db);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), CREATE_ACCOUNT_PATH);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(h.calls.length, 0, "nothing written before the response");
  for (const t of h.scheduled) await t();
  assert.deepEqual(h.calls, ["home_create_click"]);
});

test("robots, prefetches and other sources still get the redirect but aren't counted", () => {
  for (const [url, headers] of [
    ["https://x/api/cta/create-account?from=home", { "user-agent": "Googlebot/2.1" }],
    ["https://x/api/cta/create-account?from=home", { "user-agent": BROWSER, "next-router-prefetch": "1" }],
    ["https://x/api/cta/create-account?from=elsewhere", { "user-agent": BROWSER }],
    ["https://x/api/cta/create-account", { "user-agent": BROWSER }],
  ] as const) {
    const h = harness();
    const res = createAccountRedirect(new Request(url, { headers }), h.schedule, () => h.db);
    assert.equal(res.status, 303, url);
    assert.equal(h.scheduled.length, 0, `${url} ${JSON.stringify(headers)}`);
  }
});

test("a counting failure never throws; clicks per view reads as a ratio", async () => {
  const errors: unknown[] = [];
  const log = console.error;
  console.error = (...a: unknown[]) => void errors.push(a);
  try {
    await bumpPublicCount(harness({ message: "down" }).db, "home_view");
    await bumpPublicCount({ rpc: () => { throw new Error("no network"); } }, "home_view");
  } finally {
    console.error = log;
  }
  assert.equal(errors.length, 2);
  assert.equal(clicksPerView(200, 13), "0.07");
  assert.equal(clicksPerView(0, 0), "–");
});

test("migration 0200 stores two daily totals only, writable through the service-role function", () => {
  const sql = read("../../../supabase/migrations/0200_home_cta_count.sql");
  const table = sql.split("create table public_page_count (")[1].split(");")[0];
  assert.deepEqual([...table.matchAll(/^\s+(\w+) /gm)].map((m) => m[1]), ["day", "metric", "n", "primary"]);
  assert.match(sql, /alter table public_page_count enable row level security;/);
  assert.match(sql, /revoke all on public_page_count from anon, authenticated;/);
  assert.match(sql, /revoke all on function bump_public_count\(text\) from public, anon, authenticated;/);
  assert.match(sql, /grant execute on function bump_public_count\(text\) to service_role;/);
  assert.match(sql, /revoke all on admin_home_cta from anon, authenticated;/);
});

test("a burst from one visitor counts once; other visitors still count", async () => {
  const req = (ip: string) => new Request("https://mytaillog.com/api/cta/create-account?from=home", { headers: { "user-agent": BROWSER, "x-forwarded-for": `${ip}, 10.0.0.1` } });
  const h = harness();
  for (let i = 0; i < 20; i++) assert.equal(createAccountRedirect(req("203.0.113.9"), h.schedule, () => h.db).status, 303, "always redirected");
  createAccountRedirect(req("203.0.113.10"), h.schedule, () => h.db);
  for (const t of h.scheduled) await t();
  assert.deepEqual(h.calls, ["home_create_click", "home_create_click"], "one per visitor");
  // Views: a few per minute per visitor, then the window resets.
  const view = hdrs({ "user-agent": BROWSER, "x-forwarded-for": "192.0.2.44" });
  const t0 = new Date("2026-11-29T10:00:00Z");
  const counted = Array.from({ length: 10 }, () => shouldCount(view, "home_view", t0)).filter(Boolean).length;
  assert.equal(counted, 3);
  assert.equal(shouldCount(view, "home_view", new Date(t0.getTime() + 61_000)), true, "next minute counts again");
  assert.match(HOME, /shouldCount\(await headers\(\), "home_view"\)/);
});
