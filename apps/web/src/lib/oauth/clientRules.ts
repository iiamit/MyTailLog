// Rules for self-service OAuth clients, shared by the developer portal. The database enforces the same (0226).

// Redirect URIs are an EXACT-match allowlist (anti open-redirect). Only https,
// or http on a loopback host for development. No fragments, wildcards or
// user:password@. The database enforces the same rule (0226), so a direct
// PostgREST write can't skip it; this check only gives the friendlier message.
export function invalidRedirect(u: string): boolean {
  if (/[\s#]/.test(u) || u.length > 2000) return true;
  try {
    const url = new URL(u);
    if (url.hash || url.username || url.password || !url.hostname) return true;
    if (url.protocol === "https:") return false;
    if (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return false;
    return true;
  } catch {
    return true;
  }
}

/** A name that reads as "MyTailLog" (case, spacing, punctuation and i/l/1/0 swaps ignored) is ours, not a client's. */
export function impersonatesUs(name: string): boolean {
  return /mytalllog/.test(name.toLowerCase().replace(/[^a-z0-9|!]/g, "").replace(/[i1|!]/g, "l").replace(/0/g, "o"));
}
