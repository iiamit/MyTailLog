// CSP violation reports (report-uri and report-to, csp.config.mjs). The browser posts them on its own; nothing in a
// report is trusted. Only the directive, the blocked origin and a redacted page path are logged: link tokens in
// /r, /m, /transfer and /api/calendar paths and every query string are dropped, so a log line never carries a key.

export type CspViolation = { directive: string; blocked: string; page: string; disposition: string };

export const MAX_BODY = 16 * 1024;
const MAX_REPORTS = 10;

/** A URL reduced to what is safe to log: an origin for other sites, a path with token segments masked for ours. */
export function redactUrl(raw: unknown, selfOrigin: string): string {
  if (typeof raw !== "string" || !raw) return "";
  if (/^(inline|eval|wasm-eval|trusted-types-policy|trusted-types-sink|self)$/.test(raw)) return raw;
  let u: URL;
  try {
    u = new URL(raw, selfOrigin);
  } catch {
    return "invalid";
  }
  if (u.protocol === "data:" || u.protocol === "blob:") return `${u.protocol}`;
  if (u.origin !== selfOrigin) return u.origin;
  const path = u.pathname
    .replace(/^\/(r|m|transfer)\/[^/]+/, "/$1/[token]")
    .replace(/^\/api\/calendar\/[^/]+/, "/api/calendar/[token]")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "[id]");
  return path.slice(0, 200);
}

const str = (v: unknown, max = 60) => (typeof v === "string" ? v.slice(0, max) : "");

function one(r: Record<string, unknown>, selfOrigin: string): CspViolation {
  // report-uri sends kebab-case keys; the Reporting API (report-to) sends camelCase inside `body`.
  return {
    directive: str(r["effective-directive"] ?? r.effectiveDirective ?? r["violated-directive"]),
    blocked: redactUrl(r["blocked-uri"] ?? r.blockedURL, selfOrigin),
    page: redactUrl(r["document-uri"] ?? r.documentURL, selfOrigin),
    disposition: str(r.disposition, 10),
  };
}

/**
 * The request body as text, or null once it passes `max` bytes: a declared Content-Length over the cap is refused
 * without reading, and the stream is cancelled as soon as the running total passes it, so a public endpoint never
 * buffers a large body.
 */
export async function readCapped(req: Request, max = MAX_BODY): Promise<string | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** The violations in a report body (either format), or null when it is not a CSP report. */
export function parseCspReport(text: string, selfOrigin: string): CspViolation[] | null {
  if (text.length > MAX_BODY) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (Array.isArray(body)) {
    const out = body
      .slice(0, MAX_REPORTS)
      .filter((r): r is { type: string; body: Record<string, unknown> } => !!r && typeof r === "object" && (r as { type?: unknown }).type === "csp-violation" && typeof (r as { body?: unknown }).body === "object" && (r as { body?: unknown }).body !== null)
      .map((r) => one(r.body, selfOrigin));
    return out.length ? out : null;
  }
  if (body && typeof body === "object" && typeof (body as Record<string, unknown>)["csp-report"] === "object" && (body as Record<string, unknown>)["csp-report"] !== null) {
    return [one((body as Record<string, Record<string, unknown>>)["csp-report"], selfOrigin)];
  }
  return null;
}
