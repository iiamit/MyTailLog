// The visitor's IP as the rate limits and view counts see it.
//
// X-Forwarded-For is a list each proxy appends to: "<whatever the client sent>, <client IP>, <load balancer>". The
// left-most entries are the client's own words, so keying a limit on them lets anyone dodge it by sending a new value
// each time. The trusted entry is the one our own front end appended: counted from the right, past the hops we run.
// Behind Firebase App Hosting (Google's external Application Load Balancer in front of Cloud Run) that is the second
// from the right; TRUSTED_PROXY_HOPS changes it for another setup. The pen-test suite (W6) checks it on TEST.
//
// Fail-safe for a wrong hop count: if the chosen entry is one of Google's own front-end addresses (or a range named in
// TRUSTED_PROXY_CIDRS), the setup has more hops than configured, and keying on it would put every visitor in one
// bucket. clientIp then steps left past such entries and logs one warning per instance. The first request also logs
// how many entries the header had (never the addresses), so the hop count can be confirmed from the logs.

type HeaderBag = { get(name: string): string | null };

const IP_RE = /^[0-9A-Fa-f:.]{2,45}$/;

/** Google front ends and load balancer health checks (cloud.google.com/load-balancing/docs/firewall-rules). */
const GOOGLE_FRONT_END = ["35.191.0.0/16", "130.211.0.0/22"];

/** How many entries at the right end of X-Forwarded-For our own infrastructure appended (default 2). */
export function trustedHops(env: string | undefined = process.env.TRUSTED_PROXY_HOPS): number {
  const n = Number(env);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : 2;
}

function ipv4ToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  if (o.some((x) => x > 255)) return null;
  return ((o[0] << 24) >>> 0) + (o[1] << 16) + (o[2] << 8) + o[3];
}

/** IPv4 CIDR ranges our own infrastructure sends from: Google's front ends plus TRUSTED_PROXY_CIDRS. */
export function infraRanges(env: string | undefined = process.env.TRUSTED_PROXY_CIDRS): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const cidr of [...GOOGLE_FRONT_END, ...(env ?? "").split(",")]) {
    const [base, bitsText] = cidr.trim().split("/");
    const start = ipv4ToInt(base ?? "");
    const bits = Number(bitsText);
    if (start === null || !Number.isInteger(bits) || bits < 8 || bits > 32) continue;
    const mask = bits === 32 ? 0xffffffff : (~((1 << (32 - bits)) - 1)) >>> 0;
    out.push([(start & mask) >>> 0, mask]);
  }
  return out;
}

/** True when ip falls in one of the ranges (IPv4 only; IPv6 never matches). */
export function isInfra(ip: string, ranges = infraRanges()): boolean {
  const n = ipv4ToInt(ip);
  return n !== null && ranges.some(([net, mask]) => ((n & mask) >>> 0) === net);
}

type Log = (message: string) => void;
const state = { shapeLogged: false, infraWarned: false };

/** For tests: log the header shape and the misconfiguration warning again. */
export function resetClientIpLogs() {
  state.shapeLogged = false;
  state.infraWarned = false;
}

/**
 * The client IP from the right-most trusted X-Forwarded-For hop, or null. A list shorter than the trusted hops (local
 * development, or a direct hit) gives its left-most entry, which no client can push out of place. An entry that is our
 * own infrastructure is stepped past to the left (see the fail-safe above). Anything that is not an IP address reads as
 * unknown.
 */
export function clientIp(h: HeaderBag, hops = trustedHops(), ranges = infraRanges(), log: Log = console.warn): string | null {
  const parts = (h.get("x-forwarded-for") ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (!state.shapeLogged) {
    state.shapeLogged = true;
    log(`clientIp: X-Forwarded-For had ${parts.length} entries; trusting hop ${hops} from the right`);
  }
  if (!parts.length) return null;
  let i = parts.length >= hops ? parts.length - hops : 0;
  if (isInfra(parts[i], ranges)) {
    while (i > 0 && isInfra(parts[i], ranges)) i--;
    if (!state.infraWarned) {
      state.infraWarned = true;
      log(`clientIp: hop ${hops} from the right is a proxy address; TRUSTED_PROXY_HOPS is likely too low for this setup`);
    }
  }
  const ip = parts[i];
  return IP_RE.test(ip) && !isInfra(ip, ranges) ? ip : null;
}
