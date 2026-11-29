// ===========================================================================
// Mark done on the phones (06 M-STATUS-06, M-STATUS-07): the `mx.complete`
// payload a phone queues, and the new-due preview it shows before Save. The
// Kotlin core (apps/core/domain markdone/MarkDone.kt) is the phones' copy;
// packages/shared/fixtures/mark-done.json (scripts/build-markdone-fixtures.ts)
// pins both, so change one, change both and regenerate.
//
// The preview is computeStatus over the rows with exactly what the server's
// write (lib/writes/maintenance.ts markDone, SQL mark_maintenance_done) adds:
// the item's last done (and its meter), the meter reading, the item_completion
// and, for a VOR check, the 91.171(d) log entry (else the linked entry, when
// the owner picked one). So the preview is what Status shows once it syncs.
// Relative imports only: the fixture generator runs this file outside Next.
// ===========================================================================

import { computeStatus, type DueInput, type DueItem, type MeterName } from "./engine";

/** The 14 CFR 91.171(d) record of a VOR check: place, bearing error and the owner's typed name. */
export type VorLog = {
  place: string;
  bearingError: string;
  logbookId: string;
  /** The owner types their name; 91.171(d) asks for a signature. */
  signature: string;
  notes?: string | null;
};

export type MarkDoneRequest = {
  itemId: string;
  itemLabel: string;
  /** YYYY-MM-DD, never after today in the owner's time zone. */
  date: string;
  /** The meter as it read when the work was done; null when the item has no hours limit or the owner left it blank. */
  hours: number | null;
  meter: MeterName;
  vor?: VorLog | null;
  /** An entry already on the aircraft that records the work ("Link the logbook entry"); a VOR log writes its own. */
  linkEntryId?: string | null;
};

export const MARK_DONE_TYPE = "mx.complete";
const METERS: readonly string[] = ["tach", "hobbs", "airframe"];

const blank = (s: string | null | undefined) => (s ?? "").trim() === "";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Why Save can't go ahead, in the app's words; null when the request is fine. */
export function markDoneProblem(req: MarkDoneRequest, today: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(req.date)) return "Pick a date.";
  if (req.date > today) return "Pick a date on or before today.";
  if (req.hours != null && !(Number.isFinite(req.hours) && req.hours >= 0)) return "Hours must be zero or a positive number.";
  if (!METERS.includes(req.meter)) return "Pick a valid meter.";
  const v = req.vor;
  if (v && (blank(v.place) || blank(v.bearingError) || blank(v.logbookId) || blank(v.signature)))
    return "A VOR check needs the place, the bearing error, the logbook and your name (14 CFR 91.171(d)).";
  // The server refuses the same (lib/writes/maintenance.ts); a VOR check ignores the link.
  if (!v && req.linkEntryId != null && !UUID.test(req.linkEntryId)) return "That entry isn't on this aircraft.";
  return null;
}

/** The log entry's description: reads like a logbook line, not a form dump. */
export function vorDescription(v: VorLog): string {
  return `VOR accuracy check — ${v.place.trim()}, bearing error ${v.bearingError.trim()}`;
}

export function vorWorkPerformed(v: VorLog): string {
  const notes = (v.notes ?? "").trim();
  return `VOR receiver accuracy check performed per 14 CFR 91.171. Place: ${v.place.trim()}. Bearing error: ${v.bearingError.trim()}.${notes ? ` ${notes}` : ""}`;
}

export function markDoneLabel(req: MarkDoneRequest): string {
  return `${req.itemLabel} marked done`;
}

/**
 * The `mx.complete` payload (lib/writes/maintenance.ts MarkDoneInput). One id, the mutation's, keys the meter
 * reading, the completion and the log entry, so a retry after a lost response never writes any of them twice.
 */
export function markDonePayload(mutationId: string, req: MarkDoneRequest): Record<string, unknown> {
  const v = req.vor ?? null;
  return {
    itemId: req.itemId,
    entryId: mutationId,
    completionId: mutationId,
    recordCompletion: true,
    date: req.date,
    hours: req.hours,
    meter: req.meter,
    logbookId: v ? v.logbookId : null,
    description: v ? vorDescription(v) : null,
    workPerformed: v ? vorWorkPerformed(v) : null,
    signature: v ? v.signature.trim() : null,
    linkEntryId: v ? null : req.linkEntryId ?? null,
    tach: req.meter === "tach" ? req.hours : null,
    hobbs: req.meter === "hobbs" ? req.hours : null,
  };
}

/** The rows after the server applies the change (SQL mark_maintenance_done), as the due engine reads them. */
export function applyMarkDone(input: DueInput, mutationId: string, req: MarkDoneRequest): DueInput {
  const v = req.vor ?? null;
  const on = (m: MeterName) => (req.meter === m ? req.hours : null);
  return {
    ...input,
    maintenance_item: (input.maintenance_item ?? []).map((m) =>
      m.id === req.itemId ? { ...m, last_done_date: req.date, last_done_hours: req.hours, meter: req.meter } : m),
    hours_reading: req.hours == null ? input.hours_reading ?? []
      : [...(input.hours_reading ?? []), { id: mutationId, reading_date: req.date, tach: on("tach"), hobbs: on("hobbs"), airframe: on("airframe"), source: "manual" }],
    log_entry: v ? [...(input.log_entry ?? []), {
      id: mutationId, logbook_id: v.logbookId, page_id: null, entry_date: req.date, tach: on("tach"), hobbs: on("hobbs"),
      trust: "confirmed", signature_name: v.signature.trim(), description: vorDescription(v), work_performed: vorWorkPerformed(v),
    }] : input.log_entry ?? [],
    item_completion: [...(input.item_completion ?? []), {
      id: mutationId, maintenance_item_id: req.itemId, ad_compliance_id: null, log_entry_id: v ? mutationId : req.linkEntryId ?? null,
      done_date: req.date, done_hours: req.hours,
    }],
  };
}

/** The item as Status will show it once the change syncs; null when the item isn't among the rows. */
export function previewMarkDone(input: DueInput, mutationId: string, req: MarkDoneRequest, today: string): DueItem | null {
  return computeStatus(applyMarkDone(input, mutationId, req), today).items.find((i) => i.key === `mx:${req.itemId}`) ?? null;
}
