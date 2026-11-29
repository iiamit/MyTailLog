// Rules for self-service OAuth clients, shared by the developer portal. The database enforces the same (0226).

// Redirect URIs are an EXACT-match allowlist (anti open-redirect). Only https,
// or http on a loopback host for development. No fragments, wildcards or
// user:password@. The database enforces the same rule (0226), so a direct
// PostgREST write can't skip it; this check only gives the friendlier message.
// The patterns are oauth_redirect_uri_ok's (0226), applied to the raw string:
// an https host is ASCII letters, digits, dots and hyphens (no IDN, underscore or
// IPv6 literal); loopback http is localhost, 127.0.0.1 or [::1].
const HTTPS_REDIRECT = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?([/?].*)?$/;
const LOOPBACK_REDIRECT = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?([/?].*)?$/;

export function invalidRedirect(u: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (/[\s#\x00-\x1f\x7f]/.test(u) || u.length > 2000) return true;
  if (!HTTPS_REDIRECT.test(u) && !LOOPBACK_REDIRECT.test(u)) return true;
  try {
    const url = new URL(u);
    return Boolean(url.hash || url.username || url.password || !url.hostname);
  } catch {
    return true;
  }
}

/**
 * Client names are printable ASCII (letters, digits, spaces, punctuation), so a
 * Cyrillic "а" or a dotless "ı" can't make a name that reads as MyTailLog slip
 * past impersonatesUs. The database enforces the same (oauth_client_name_ok).
 */
export function invalidClientName(name: string): boolean {
  return !/^[ -~]+$/.test(name);
}

/** A name that reads as "MyTailLog" (case, spacing, punctuation and i/l/1/0 swaps ignored) is ours, not a client's. */
export function impersonatesUs(name: string): boolean {
  return /mytalllog/.test(name.toLowerCase().replace(/[^a-z0-9|!]/g, "").replace(/[i1|!]/g, "l").replace(/0/g, "o"));
}
