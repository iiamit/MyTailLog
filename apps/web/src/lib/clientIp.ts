// The visitor's IP as the rate limits and view counts see it.
//
// X-Forwarded-For is a list each proxy appends to: "<whatever the client sent>, <client IP>, <load balancer>". The
// left-most entries are the client's own words, so keying a limit on them lets anyone dodge it by sending a new value
// each time. The trusted entry is the one our own front end appended: counted from the right, past the hops we run.
// Behind Firebase App Hosting (Google's external Application Load Balancer in front of Cloud Run) that is the second
// from the right; TRUSTED_PROXY_HOPS changes it for another setup. The pen-test suite (W6) checks it on TEST.

type HeaderBag = { get(name: string): string | null };

const IP_RE = /^[0-9A-Fa-f:.]{2,45}$/;

/** How many entries at the right end of X-Forwarded-For our own infrastructure appended (default 2). */
export function trustedHops(env: string | undefined = process.env.TRUSTED_PROXY_HOPS): number {
  const n = Number(env);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : 2;
}

/**
 * The client IP from the right-most trusted X-Forwarded-For hop, or null. A list shorter than the trusted hops (local
 * development, or a direct hit) gives its left-most entry, which no client can push out of place. Anything that is
 * not an IP address reads as unknown.
 */
export function clientIp(h: HeaderBag, hops = trustedHops()): string | null {
  const parts = (h.get("x-forwarded-for") ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const ip = parts.length >= hops ? parts[parts.length - hops] : parts[0];
  return IP_RE.test(ip) ? ip : null;
}
