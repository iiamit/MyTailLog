import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clientIp, infraRanges, isInfra, resetClientIpLogs, trustedHops } from "../src/lib/clientIp";
import { hitShared, type RateRpc } from "../src/lib/rateLimit";
import {
  ENDED_PAGE, LINK_PHOTO_RATE, LINK_VIEW_RATE, mechanicLinkGate, mechanicLinkPhotoRateLimited, mechanicLinkRateLimited, visitorKey,
  type GateDeps,
} from "../src/lib/publicLinkGate";
import { roomRateLimited, ROOM_VIEW_RATE, visitorOf } from "../src/lib/recordRoom";

// PEN-04 (security review F6): the public-link limits key on the trusted X-Forwarded-For hop, count on one shared
// counter, cover /m and /m/photo, and ended mechanic links answer 410.

const hdrs = (h: Record<string, string>) => new Headers(h);
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("the client IP is the right-most trusted hop, not what the client wrote", () => {
  // App Hosting: "<client-sent>, <client IP>, <load balancer>".
  assert.equal(clientIp(hdrs({ "x-forwarded-for": "203.0.113.9, 34.120.0.1" })), "203.0.113.9");
  assert.equal(clientIp(hdrs({ "x-forwarded-for": "1.2.3.4, 203.0.113.9, 34.120.0.1" })), "203.0.113.9");
  assert.equal(clientIp(hdrs({ "x-forwarded-for": "9.9.9.9, 8.8.8.8, 1.2.3.4, 203.0.113.9, 34.120.0.1" })), "203.0.113.9");
  // A single entry (local development, a direct hit) is the only one there is.
  assert.equal(clientIp(hdrs({ "x-forwarded-for": "198.51.100.7" })), "198.51.100.7");
  assert.equal(clientIp(hdrs({})), null);
  assert.equal(clientIp(hdrs({ "x-forwarded-for": "evil, 34.120.0.1" })), null, "not an address reads as unknown");
  assert.equal(clientIp(hdrs({ "x-forwarded-for": "2001:db8::1, 34.120.0.1" })), "2001:db8::1");
});

test("TRUSTED_PROXY_HOPS moves the trusted hop, within sane bounds", () => {
  assert.equal(trustedHops(undefined), 2);
  assert.equal(trustedHops("1"), 1);
  assert.equal(trustedHops("0"), 2);
  assert.equal(trustedHops("x"), 2);
  assert.equal(clientIp(hdrs({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" }), 1), "203.0.113.9");
});

test("a hop count that is too low steps past Google's front ends instead of keying every visitor on one address", () => {
  resetClientIpLogs();
  const logs: string[] = [];
  const log = (m: string) => logs.push(m);
  const ranges = infraRanges(undefined);
  // An extra Google hop on the right (for example a CDN in front of the load balancer) with the default of 2.
  const threeHops = "9.9.9.9, 203.0.113.9, 35.191.4.20, 34.120.0.1";
  assert.equal(clientIp(hdrs({ "x-forwarded-for": threeHops }), 2, ranges, log), "203.0.113.9");
  assert.equal(clientIp(hdrs({ "x-forwarded-for": "203.0.113.10, 130.211.1.7, 130.211.0.9, 34.120.0.1" }), 2, ranges, log), "203.0.113.10");
  // Two visitors behind the same extra hop keep separate keys.
  assert.notEqual(
    clientIp(hdrs({ "x-forwarded-for": "198.51.100.1, 35.191.4.20, 34.120.0.1" }), 2, ranges, log),
    clientIp(hdrs({ "x-forwarded-for": "198.51.100.2, 35.191.4.20, 34.120.0.1" }), 2, ranges, log),
  );
  // The correct chain length is unchanged.
  assert.equal(clientIp(hdrs({ "x-forwarded-for": "9.9.9.9, 203.0.113.9, 34.120.0.1" }), 2, ranges, log), "203.0.113.9");
  // Only proxies in the header: unknown, never a proxy address as the visitor.
  assert.equal(clientIp(hdrs({ "x-forwarded-for": "35.191.0.1, 35.191.0.2" }), 2, ranges, log), null);
  // One shape line (a count, never addresses) and one misconfiguration warning per instance.
  assert.equal(logs.filter((m) => m.includes("entries")).length, 1);
  assert.equal(logs.filter((m) => m.includes("TRUSTED_PROXY_HOPS is likely too low")).length, 1);
  for (const m of logs) assert.ok(!/\d+\.\d+\.\d+\.\d+/.test(m), `logged an address: ${m}`);
  // TRUSTED_PROXY_CIDRS adds a range; junk entries are ignored.
  assert.ok(isInfra("10.8.0.3", infraRanges("10.8.0.0/16, nonsense, 1.2.3.4/99")));
  assert.ok(!isInfra("10.9.0.3", infraRanges("10.8.0.0/16")));
  assert.ok(!isInfra("2001:db8::1", ranges));
});

test("rotating X-Forwarded-For does not get a visitor a new room or link counter", () => {
  const spoof = (n: number) => hdrs({ "x-forwarded-for": `10.0.${n}.1, 203.0.113.9, 34.120.0.1` });
  assert.equal(visitorOf(spoof(1)).ip, visitorOf(spoof(2)).ip);
  assert.equal(visitorKey(clientIp(spoof(1))), visitorKey(clientIp(spoof(200))));
  assert.notEqual(visitorKey("203.0.113.9"), visitorKey("203.0.113.10"));
  assert.ok(!visitorKey("203.0.113.9").includes("203"), "the key is a hash, never the IP");
});

/** A stand-in for public_rate_hit (0220): one counter per key shared by every caller. */
function sharedCounter() {
  const counts = new Map<string, number>();
  const calls: string[] = [];
  const rpc: RateRpc = {
    rpc: (_fn, args) => {
      calls.push(args.p_key);
      const n = (counts.get(args.p_key) ?? 0) + 1;
      counts.set(args.p_key, n);
      return Promise.resolve({ data: n > args.p_limit ? 42 : 0, error: null });
    },
  };
  return { db: () => rpc, calls };
}

test("hitShared counts on the shared counter and reports the wait", async () => {
  const { db, calls } = sharedCounter();
  assert.equal(await hitShared("k", 2, 60_000, db), null);
  assert.equal(await hitShared("k", 2, 60_000, db), null);
  assert.equal(await hitShared("k", 2, 60_000, db), 42);
  assert.deepEqual(calls, ["k", "k", "k"]);
});

test("hitShared falls back to a per-instance counter when the database call fails, never to no limit", async () => {
  const failing: RateRpc = { rpc: () => Promise.resolve({ data: null, error: { message: "down" } }) };
  const key = `fallback-${Math.random()}`;
  for (let i = 0; i < 3; i++) assert.equal(await hitShared(key, 3, 60_000, () => failing), null);
  assert.ok((await hitShared(key, 3, 60_000, () => failing))! > 0);
  const throwing = (): RateRpc => {
    throw new Error("no service key");
  };
  const key2 = `throw-${Math.random()}`;
  assert.equal(await hitShared(key2, 1, 60_000, throwing), null);
  assert.ok((await hitShared(key2, 1, 60_000, throwing))! > 0);
});

test("W6: /r answers 429 past the limit whatever X-Forwarded-For says", async () => {
  const { db } = sharedCounter();
  let limited = 0;
  for (let i = 0; i < ROOM_VIEW_RATE + 5; i++) {
    const v = visitorOf(hdrs({ "x-forwarded-for": `10.1.${i % 250}.${i % 7}, 203.0.113.50, 34.120.0.1` }));
    if (await roomRateLimited(v, db)) limited++;
  }
  assert.equal(limited, 5);
});

test("W6: /m and /m/photo are limited per visitor whatever X-Forwarded-For says", async () => {
  const { db } = sharedCounter();
  let limited = 0;
  for (let i = 0; i < LINK_VIEW_RATE + 3; i++) {
    if (await mechanicLinkRateLimited(hdrs({ "x-forwarded-for": `10.2.${i % 250}.1, 203.0.113.51, 34.120.0.1` }), db)) limited++;
  }
  assert.equal(limited, 3);
  let photosLimited = 0;
  for (let i = 0; i < LINK_PHOTO_RATE + 2; i++) {
    if (await mechanicLinkPhotoRateLimited(hdrs({ "x-forwarded-for": `10.3.${i % 250}.1, 203.0.113.52, 34.120.0.1` }), db)) photosLimited++;
  }
  assert.equal(photosLimited, 2);
  const photo = read("../src/app/(v1)/m/[token]/photo/[photoId]/route.ts");
  assert.match(photo, /await mechanicLinkPhotoRateLimited\(req\.headers\)/);
  assert.ok(photo.indexOf("mechanicLinkPhotoRateLimited(req.headers)") < photo.indexOf("openLink("), "the limit runs before the token lookup");
});

test("a link page with every photo it can hold loads within both limits", async () => {
  // The most a link can show: 20 squawks (0076's cap) with 8 photos each, loaded twice (a reload) within a minute.
  const { db } = sharedCounter();
  const h = hdrs({ "x-forwarded-for": "203.0.113.53, 34.120.0.1" });
  for (let load = 0; load < 2; load++) {
    assert.equal(await mechanicLinkRateLimited(h, db), null, "the page");
    for (let p = 0; p < 20 * 8; p++) assert.equal(await mechanicLinkPhotoRateLimited(h, db), null, `photo ${p} of load ${load}`);
  }
  const page = read("../src/app/(v1)/m/[token]/page.tsx");
  assert.match(page, /\?thumb`\}[^>]*loading="lazy"/, "thumbnails load lazily");
});

const req = (pathname: string, h: Record<string, string> = {}) => ({ nextUrl: { pathname }, headers: hdrs(h) });
const deps = (o: Partial<GateDeps> = {}): GateDeps => ({ rateLimited: async () => null, isLive: async () => true, ...o });

test("the mechanic link gate answers 410 for an ended link, the same page for every reason", async () => {
  const ended = await mechanicLinkGate(req("/m/AAAAAAAAAAAAAAAAAAAAAA"), deps({ isLive: async () => false }));
  assert.equal(ended?.status, 410);
  assert.equal(ended?.body, ENDED_PAGE);
  assert.equal(ended?.headers["referrer-policy"], "no-referrer");
  assert.match(ended?.headers["x-robots-tag"] ?? "", /noindex/);
  assert.equal(ended?.headers["cache-control"], "private, no-store");
  assert.ok(!/<script/i.test(ENDED_PAGE), "the gate page runs no script");
  const malformed = await mechanicLinkGate(req("/m/%E0%A4%A"), deps());
  assert.equal(malformed?.status, 410);
});

test("the mechanic link gate lets a live link render and leaves other paths alone", async () => {
  assert.equal(await mechanicLinkGate(req("/m/AAAAAAAAAAAAAAAAAAAAAA"), deps()), null);
  assert.equal(await mechanicLinkGate(req("/m/AAAAAAAAAAAAAAAAAAAAAA/"), deps()), null);
  let looked = false;
  const spy = deps({
    isLive: async () => {
      looked = true;
      return false;
    },
  });
  for (const p of ["/r/abc", "/m/abc/photo/p", "/hangar", "/m"]) assert.equal(await mechanicLinkGate(req(p), spy), null);
  assert.equal(looked, false, "only /m/<token> is gated here (the photo route gates itself)");
});

test("the mechanic link gate rate-limits before it looks the token up", async () => {
  let looked = false;
  const limited = await mechanicLinkGate(
    req("/m/AAAAAAAAAAAAAAAAAAAAAA"),
    deps({
      rateLimited: async () => 17,
      isLive: async () => {
        looked = true;
        return true;
      },
    }),
  );
  assert.equal(limited?.status, 429);
  assert.equal(limited?.headers["retry-after"], "17");
  assert.equal(looked, false);
});

test("the proxy runs the gate, and the record room routes await the shared limit", () => {
  assert.match(read("../src/proxy.ts"), /await mechanicLinkGate\(request\)/);
  for (const f of ["../src/app/(v1)/r/[token]/page/[pageId]/route.ts", "../src/app/(v1)/r/[token]/doc/[docId]/route.ts", "../src/lib/share/room.ts"]) {
    assert.match(read(f), /await roomRateLimited\(visitor\)/, f);
  }
  assert.match(read("../src/app/(v1)/r/[token]/page.tsx"), /await roomRateLimited\(visitor\)/);
});

test("no code keys on the left-most X-Forwarded-For entry any more", () => {
  for (const f of ["../src/lib/recordRoom.ts", "../src/app/(v1)/m/[token]/page.tsx", "../src/lib/publicCount.ts", "../src/lib/oauth/bridge.ts"]) {
    assert.ok(!/x-forwarded-for"\)\?\.split\(","\)\[0\]/.test(read(f)), `${f} still reads the client-supplied hop`);
  }
});
