import Provider, { type Configuration } from "oidc-provider";
import { SupabaseAdapter } from "./adapter";
import { OAUTH_SCOPES } from "./scopes";

export { OAUTH_SCOPES };

// Where third-party apps discover us. oidc-provider mounts every route under the
// issuer's pathname, so this MUST match the Pages API mount (/api/oidc/*).
export function oauthIssuer(): string {
  const site = process.env.NEXT_PUBLIC_SITE_URL;
  if (!site) throw new Error("NEXT_PUBLIC_SITE_URL is required for the OAuth issuer");
  return `${site.replace(/\/$/, "")}/api/oidc`;
}

let provider: Provider | null = null;

// Offline integrations renew tokens within a one-year consent period. A rotated
// token must never outlive the grant that authorizes it.
export const oauthTokenTTL: NonNullable<Configuration["ttl"]> = {
  AccessToken: 3600,
  AuthorizationCode: 600,
  RefreshToken(ctx, token, client) {
    const grant = ctx.oidc.entities.Grant;
    if (!grant) throw new Error("A grant is required to issue a refresh token");
    // Confidential offline clients may have no updates for weeks; consent, not activity, bounds access.
    return client.clientAuthMethod !== "none" && token.scope?.split(" ").includes("offline_access")
      ? grant.remainingTTL
      : Math.min(14 * 24 * 3600, grant.remainingTTL);
  },
  Grant: 365 * 24 * 3600,
  Session: 14 * 24 * 3600,
  Interaction: 3600,
};

/**
 * Signing keys for oidc-provider's interaction and session cookies. A dedicated
 * OIDC_COOKIE_SECRET is required: it fails closed (the OAuth routes answer 503)
 * rather than reuse ENCRYPTION_KEY, so one leaked secret can't both decrypt
 * stored credentials and forge consent cookies. Comma-separated values rotate:
 * the first signs, the rest still verify.
 */
export function oidcCookieKeys(env: Partial<Record<string, string>> = process.env): string[] {
  const keys = (env.OIDC_COOKIE_SECRET ?? "").split(",").map((k) => k.trim()).filter(Boolean);
  if (keys.length === 0) {
    throw new Error("OIDC_COOKIE_SECRET is not set. OAuth is disabled until it is (see docs/deploy-prerequisites.md).");
  }
  if (keys.some((k) => k.length < 32)) {
    throw new Error("OIDC_COOKIE_SECRET must be at least 32 characters (`openssl rand -base64 32`).");
  }
  if (env.ENCRYPTION_KEY && keys.includes(env.ENCRYPTION_KEY)) {
    throw new Error("OIDC_COOKIE_SECRET must differ from ENCRYPTION_KEY.");
  }
  return keys;
}

// Lazily build a singleton. Throws (→ route returns 503) when OIDC_JWKS or OIDC_COOKIE_SECRET is unset
// so the rest of the app runs fine without the secret; only /api/oidc/* needs it.
export function getOAuthProvider(): Provider {
  if (provider) return provider;

  const rawJwks = process.env.OIDC_JWKS;
  if (!rawJwks) throw new Error("OIDC_JWKS is not configured");
  let jwks: Configuration["jwks"];
  try {
    jwks = JSON.parse(rawJwks) as Configuration["jwks"];
  } catch {
    throw new Error("OIDC_JWKS is not valid JSON");
  }
  const cookieKeys = oidcCookieKeys();

  const config: Configuration = {
    adapter: (name) => new SupabaseAdapter(name),
    jwks,
    // No static clients — they're loaded dynamically from oauth_client via the
    // adapter's Client.find (the self-serve portal's table).
    clients: [],
    scopes: [...OAUTH_SCOPES],
    claims: { openid: ["sub"] },
    responseTypes: ["code"], // OAuth 2.1: authorization code only (no implicit)
    pkce: { required: () => true },
    cookies: { keys: cookieKeys },
    ttl: oauthTokenTTL,
    features: {
      devInteractions: { enabled: false }, // never the built-in dev login UI
      revocation: { enabled: true },
      introspection: { enabled: true },
      registration: { enabled: false }, // portal owns client creation, not DCR
      rpInitiatedLogout: { enabled: false },
    },
    // Consent/login UI (P1c). ABSOLUTE, anchored to the canonical issuer origin —
    // NOT relative. oidc-provider resolves a relative interaction URL against the
    // request Host, which on a container/preview (bound to 0.0.0.0:8080, with
    // x-forwarded-host not carrying the public name) leaks
    // `https://0.0.0.0:8080/oauth/consent/...` into the redirect and breaks
    // session/cookie continuity → the consent screen loops. The issuer origin is
    // the canonical public URL (from NEXT_PUBLIC_SITE_URL), so use it directly.
    interactions: {
      url(_ctx, interaction) {
        return `${new URL(oauthIssuer()).origin}/oauth/consent/${interaction.uid}`;
      },
    },
    // Access tokens carry the Supabase user id as `sub`; the Resource Server (P2)
    // resolves per-aircraft grants from it. Claims stay minimal (no PII leak).
    async findAccount(_ctx, sub) {
      return {
        accountId: sub,
        async claims() {
          return { sub };
        },
      };
    },
  };

  const p = new Provider(oauthIssuer(), config);
  // In prod, TLS terminates at Firebase App Hosting and we trust x-forwarded-*.
  // Locally (http://localhost) there's no such header, so leave proxy off.
  // The request reaches us through fetch-to-node with no real TLS socket, so
  // trust the proxy headers: prod (App Hosting) sets x-forwarded-proto=https;
  // locally there's none, so the protocol resolves to http (matching the issuer).
  p.proxy = true;
  // Surface internal provider failures (otherwise oidc-provider swallows them as
  // a generic "server_error" to the client).
  p.on("server_error", (_ctx, err) => console.error("[oidc] server_error:", err));
  provider = p;
  return p;
}
