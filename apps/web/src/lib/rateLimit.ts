// Fixed-window request counters (09 §4.14).
//
// hit(): in-memory, so each Cloud Run instance counts on its own. Fine for soft limits (a counter, the OAuth resource
// server's burst guard).
// hitShared(): one counter for every instance, kept in Postgres (public_rate_hit, migration 0220). The public link
// limits (/r, /m) use it, so a scraper gets the same wall whichever instance answers. If the database call fails it
// falls back to the in-memory counter rather than letting every request through.
const windows = new Map<string, { count: number; resetAt: number }>();

/** Count one request for `key`. Returns null when allowed, else the seconds until the window resets. */
export function hit(key: string, limit: number, windowMs: number, now = Date.now()): number | null {
  const w = windows.get(key);
  if (!w || now >= w.resetAt) {
    if (windows.size > 10_000) for (const [k, v] of windows) if (now >= v.resetAt) windows.delete(k);
    windows.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }
  if (w.count >= limit) {
    // Once per key and window: how often limits bite says whether the per-instance count needs a shared store.
    if (w.count++ === limit) console.warn("[shortcut-trigger]", { at: "lib/rateLimit.ts:hit", limit, windowMs });
    return Math.max(1, Math.ceil((w.resetAt - now) / 1000));
  }
  w.count += 1;
  return null;
}

/** The one RPC hitShared needs; the service client satisfies it. */
export type RateRpc = {
  rpc(
    fn: "public_rate_hit",
    args: { p_key: string; p_limit: number; p_window_seconds: number },
  ): PromiseLike<{ data: number | null; error: { message: string } | null }>;
};

let warnedFallback = false;

/**
 * Count one request for `key` on the shared counter. Null when allowed, else the seconds until the window resets.
 * `db` is a lazy getter so a missing service key (a bare build, unit tests) also lands on the in-memory fallback.
 */
export async function hitShared(key: string, limit: number, windowMs: number, db: () => RateRpc): Promise<number | null> {
  const windowSeconds = Math.max(1, Math.round(windowMs / 1000));
  try {
    const { data, error } = await db().rpc("public_rate_hit", { p_key: key.slice(0, 200), p_limit: limit, p_window_seconds: windowSeconds });
    if (error) throw new Error(error.message);
    if (typeof data !== "number") throw new Error("public_rate_hit returned no count");
    return data > 0 ? data : null;
  } catch (e) {
    if (!warnedFallback) {
      warnedFallback = true;
      console.warn("[rate-limit] shared counter unavailable, counting per instance", e instanceof Error ? e.message : e);
    }
    return hit(key, limit, windowMs);
  }
}
