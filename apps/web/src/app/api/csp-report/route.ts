import { clientIp } from "@/lib/clientIp";
import { parseCspReport, readCapped } from "@/lib/cspReport";
import { publicOrigin } from "@/lib/publicOrigin";
import { hit } from "@/lib/rateLimit";

export const runtime = "nodejs";

/** Reports per visitor per minute that reach the log; the rest are dropped (still 204, so the browser stops). */
const REPORT_RATE = 20;

// POST /api/csp-report: where browsers send Content-Security-Policy violations (report-uri and report-to, set by
// csp.config.mjs). Public by necessity: the browser sends no credentials. It writes nothing but a log line, keeps
// nothing a report says beyond the redacted fields (lib/cspReport.ts), and always answers 204.
export async function POST(req: Request) {
  // Read at most 16 KB: the proxy skips /api, so nothing upstream caps this public body.
  const text = await readCapped(req);
  const violations = text === null ? null : parseCspReport(text, publicOrigin(req));
  if (violations && hit(`csp:${clientIp(req.headers) ?? "unknown"}`, REPORT_RATE, 60_000) === null) {
    for (const v of violations) console.warn("[csp-violation]", v);
  }
  return new Response(null, { status: 204 });
}
