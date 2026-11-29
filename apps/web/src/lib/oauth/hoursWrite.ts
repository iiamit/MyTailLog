import { ApiError } from "./resource";

// Shaping and validation for POST /api/v1/aircraft/{id}/hours (hours:write).
// Pure, so the provenance and date rules are unit-tested without HTTP.
//
// A reading written through the API belongs to the OAuth client that sent it:
// source 'api', oauth_client_id = the client, and external_ref namespaced as
// "<client_id>:<caller ref>". The unique key (aircraft_id, source, external_ref)
// is therefore scoped per client, so no app can overwrite a MyFlightBook-synced
// reading or another app's (migration 0123).

export const API_SOURCE = "api";

export type ApiReadingRow = {
  aircraft_id: string;
  hobbs: number | null;
  tach: number | null;
  reading_date: string;
  source: typeof API_SOURCE;
  oauth_client_id: string;
  synced_by: string;
  external_ref: string;
  updated_at: string;
};

/** A positive finite meter value, null when absent. Throws 400 on a bad value. */
function meter(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0)
    throw new ApiError(400, "invalid_request", "hobbs/tach must be positive numbers.");
  return Math.round(v * 10) / 10;
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** A real calendar date (YYYY-MM-DD), or null. */
function calendarDate(v: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (!m) return null;
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) && isoDay(new Date(t)) === day ? day : null;
}

/** The namespaced external_ref stored for a caller's ref. */
export const clientRef = (clientId: string, ref: string) => `${clientId}:${ref}`;

/** The caller's own ref, as the API returns it. */
export function callerRef(clientId: string, stored: string | null): string | null {
  const prefix = `${clientId}:`;
  return stored != null && stored.startsWith(prefix) ? stored.slice(prefix.length) : stored;
}

/**
 * Validate one reading input into an upsert row. hobbs and tach are independent
 * timelines, so a caller pushes them as SEPARATE readings (each with its own
 * date + external_ref) when they came from different flights. A reading dated
 * after tomorrow (UTC, to allow time zones ahead of UTC) is refused: it would
 * become the "latest" meter in both engines.
 */
export function toApiRow(
  raw: unknown,
  ctx: { aircraftId: string; accountId: string; clientId: string; now?: Date },
): ApiReadingRow {
  if (!raw || typeof raw !== "object") throw new ApiError(400, "invalid_request", "Each reading must be an object.");
  const r = raw as Record<string, unknown>;
  const hobbs = meter(r.hobbs);
  const tach = meter(r.tach);
  if (hobbs == null && tach == null) throw new ApiError(400, "invalid_request", "Each reading needs hobbs and/or tach.");
  const now = ctx.now ?? new Date();
  let reading_date = isoDay(now);
  if (r.reading_date != null) {
    const parsed = typeof r.reading_date === "string" ? calendarDate(r.reading_date) : null;
    if (!parsed) throw new ApiError(400, "invalid_request", "reading_date must be a date (YYYY-MM-DD).");
    reading_date = parsed;
  }
  const latest = isoDay(new Date(now.getTime() + 86_400_000));
  if (reading_date > latest) throw new ApiError(400, "invalid_request", "reading_date can't be in the future.");
  const ref =
    typeof r.external_ref === "string" && r.external_ref.trim()
      ? r.external_ref.trim().slice(0, 200)
      : `${reading_date}:${hobbs ?? ""}:${tach ?? ""}`; // deterministic → repeat pushes dedupe
  return {
    aircraft_id: ctx.aircraftId,
    hobbs,
    tach,
    reading_date,
    source: API_SOURCE,
    oauth_client_id: ctx.clientId,
    synced_by: ctx.accountId,
    external_ref: clientRef(ctx.clientId, ref),
    updated_at: now.toISOString(),
  };
}
