import type { CurrentTach, CurrentHobbs, CurrentAirframe } from "@/lib/hobbsTach";
import { computeStatus, type DueInput } from "@/lib/due/engine";
import { apiDueBody } from "@/lib/due/v1";

/**
 * A reconciled meter for the public API: `estimated` = projected from the other
 * meter via this aircraft's hobbs↔tach ratio; `rough` = default-ratio fallback.
 * Shared by GET /api/v1/aircraft/{id}/hours and /airworthiness.
 */
export const meterOut = (m: CurrentTach | CurrentHobbs | CurrentAirframe) => ({
  value: "tach" in m ? m.tach : "hobbs" in m ? m.hobbs : m.airframe,
  estimated: m.estimated,
  rough: m.rough,
  as_of: m.asOf,
});

/** When `summary.airworthy` was deprecated (M3): 2026-11-28T00:00:00Z. */
export const AIRWORTHY_DEPRECATED_AT = Date.UTC(2026, 10, 28) / 1000;

/**
 * RFC 9745 Deprecation header (a Structured Field date, `@<unix seconds>`) and the
 * `rel="deprecation"` link to the public docs, which name the deprecated field:
 * `summary.airworthy`, replaced by `summary.nothing_overdue`. No Sunset header yet:
 * removal waits until the integrators that read it confirm they have moved.
 *
 * RFC 9745 marks a whole resource; here it covers only that one field. The endpoint
 * itself stays, and the linked docs say so. The link is absolute (the public site,
 * NEXT_PUBLIC_SITE_URL) so it resolves to the docs even when the API is served from
 * another host.
 */
export function airworthyDeprecationHeaders(site = process.env.NEXT_PUBLIC_SITE_URL || "https://mytaillog.com"): Record<string, string> {
  return {
    Deprecation: `@${AIRWORTHY_DEPRECATED_AT}`,
    Link: `<${site.replace(/\/$/, "")}/developers/docs#airworthiness>; rel="deprecation"; type="text/html"`,
  };
}

/**
 * The whole GET /api/v1/aircraft/{id}/airworthiness body: the engine's due result (lib/due/v1.ts
 * apiDueBody) wrapped in the fields integrators already read. Pure, so the contract test can pin it.
 */
export function airworthinessBody(p: {
  aircraftId: string;
  input: DueInput;
  today: string;
  tach: CurrentTach;
  hobbs: CurrentHobbs;
}) {
  const due = apiDueBody(computeStatus(p.input, p.today), p.input);
  return {
    aircraft_id: p.aircraftId,
    tail_number: p.input.aircraft.tail_number ?? null,
    as_of: due.as_of,
    current_hours: p.tach.tach, // = current_tach.value; kept for back-compat
    current_tach: meterOut(p.tach),
    current_hobbs: meterOut(p.hobbs),
    summary: due.summary,
    airworthiness_directives: due.airworthiness_directives,
    inspections: due.inspections,
  };
}
