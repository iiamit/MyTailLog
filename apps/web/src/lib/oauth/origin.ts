/** The configured public origin, shared by the issuer and the Node request bridge. */
export function oauthOrigin(developmentUrl?: string): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL;
  if (!configured && (process.env.NODE_ENV === "production" || !developmentUrl)) {
    throw new Error("NEXT_PUBLIC_SITE_URL is required for the OAuth issuer");
  }
  const value = configured || developmentUrl!;
  try {
    const url = new URL(value);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (configured && !/^https?:\/\/[^/\\?#\s]+\/?$/i.test(value)) || url.username || url.password ||
      !["http:", "https:"].includes(url.protocol) ||
      (configured && url.pathname !== "/") ||
      (process.env.NODE_ENV === "production" && url.protocol !== "https:" && !loopback)
    ) throw new Error();
    return url.origin;
  } catch {
    throw new Error("NEXT_PUBLIC_SITE_URL must be a valid HTTP(S) origin (HTTPS in production except loopback), without credentials, a path, query, or fragment");
  }
}
