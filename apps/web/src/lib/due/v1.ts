// ===========================================================================
// v1 adapter over the due engine (M3). The v1 web screens, the v1 dashboard and
// the public /api/v1 airworthiness endpoint keep their field names and shapes,
// but every due date, hours limit and urgency comes from computeStatus
// (lib/due/engine.ts, 09 §3), so they can no longer disagree with v2, the
// reminders or the phones.
//
// Pure: StatusBody + the rows it was computed from in, v1 shapes out. Relative
// imports only, so the differential test and the fixture scripts can load it.
// ===========================================================================

import type { AdComplianceRow, DueInput, DueItem, DueStatus, MaintenanceItemRow, MeterName, StatusBody } from "./engine";
import type { StatusItem } from "../status";

/** v1's four urgency words (lib/compliance.ts Urgency). */
export type V1Urgency = "overdue" | "due_soon" | "upcoming" | "none";

/** Engine status → v1 urgency: `current` was called `upcoming`, `no_record` was `none`. */
export const URGENCY_OF: Record<DueStatus, V1Urgency> = {
  overdue: "overdue",
  due_soon: "due_soon",
  current: "upcoming",
  no_record: "none",
};

/** The engine's default meter for an item (09 §3.2), used only when the engine could not place an hours limit. */
const defaultMeter = (kind: string, override: MeterName | null | undefined): MeterName =>
  override ?? (kind === "oil_change" ? "hobbs" : "tach");

/** The engine's due items by key (`mx:<id>`, `ad:<id>`, `doc:<id>`). */
export function itemsByKey(snap: StatusBody): Map<string, DueItem> {
  return new Map(snap.items.map((i) => [i.key, i]));
}

/**
 * AD statuses that mean "this directive does not apply here" (the owner marked it Does not apply or Superseded).
 * The v1 screens never listed them and the public API never let them be overdue. 09 §3.2 reads "recurring = true
 * or status = open" without a status test, so the engine still makes a recurring one a due item; until the spec
 * says otherwise, the v1 adapter keeps the v1 meaning for these rows (not due, urgency `none`).
 */
export const AD_NOT_APPLYING: ReadonlySet<string> = new Set(["not_applicable", "superseded"]);

/** Engine keys (`ad:<id>`) of the directives that do not apply, which the v1 lists and counts leave out. */
export function notApplyingKeys(input: DueInput): Set<string> {
  return new Set((input.ad_compliance ?? []).filter((a) => AD_NOT_APPLYING.has(a.status)).map((a) => `ad:${a.id}`));
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * Stitched-to-face offset of a meter: how far the engine's continuous total runs ahead of what the meter in the
 * panel reads today, because of meter replacements (`meter_reset`, 09 §3.1). Zero when the meter was never replaced
 * or has no reading.
 */
export function faceOffset(snap: StatusBody, meter: MeterName): number {
  const m = snap.meters[meter];
  return m.stitched != null && m.face != null ? round1(m.stitched - m.face) : 0;
}

/**
 * An engine hours limit (stitched scale) on the current face of its meter: the scale the public API's
 * current_hours and current_tach report (09 §3.1, "The displayed tach is the face value"), so that
 * `next_due_hours - current_hours` is the hours left. A limit set before a meter swap can come out below zero.
 */
function faceDue(snap: StatusBody, item: DueItem): number | null {
  return item.hours ? round1(item.hours.dueAt - faceOffset(snap, item.hours.meter)) : null;
}

/** Current value of a meter on the stitched scale the engine counts hours on. */
function currentOn(snap: StatusBody, item: DueItem, meter: MeterName): number | null {
  if (item.hours) return round1(item.hours.dueAt - item.hours.remaining);
  return snap.meters[meter].stitched;
}

type MxRow = MaintenanceItemRow & { notes?: string | null };
type AdRow = AdComplianceRow & { verified_report_page_id?: string | null; verified_at?: string | null };

/**
 * The v1 StatusItem list (maintenance items, then the ADs the engine tracks) for the v1 screens.
 * Documents stay on their own v1 page, so they are not in this list. Labels and notes are the
 * owner's own (v1 showed them); everything due-related is the engine's.
 */
export function v1StatusItems(snap: StatusBody, input: DueInput): StatusItem[] {
  const byKey = itemsByKey(snap);
  const out: StatusItem[] = [];
  for (const m of (input.maintenance_item ?? []) as MxRow[]) {
    const i = byKey.get(`mx:${m.id}`);
    if (!i) continue;
    const meter = i.hours?.meter ?? defaultMeter(m.kind, m.meter);
    out.push({
      id: m.id,
      source: "maintenance",
      label: m.label,
      kind: m.kind,
      regulatory: m.regulatory,
      intervalMonths: m.interval_months,
      intervalHours: m.interval_hours,
      lastDoneDate: i.lastDone?.date ?? null,
      lastDoneHours: i.lastDone?.hours ?? null,
      nextDueDate: i.calendar?.dueDate ?? null,
      nextDueHours: i.hours?.dueAt ?? null,
      notes: m.notes ?? null,
      urgency: URGENCY_OF[i.status],
      meter,
      currentForItem: currentOn(snap, i, meter),
      currentEstimated: false,
      lastDoneForItem: i.hours && m.interval_hours != null ? Math.round((i.hours.dueAt - m.interval_hours) * 10) / 10 : i.lastDone?.hours ?? null,
      nextDueForItem: i.hours?.dueAt ?? null,
      hoursUnreliable: false,
      verifiedReport: false,
      verifiedReportAt: null,
    });
  }
  for (const a of (input.ad_compliance ?? []) as AdRow[]) {
    const i = byKey.get(`ad:${a.id}`);
    if (!i || AD_NOT_APPLYING.has(a.status)) continue;
    out.push({
      id: a.id,
      source: "ad",
      label: i.label,
      kind: "ad",
      regulatory: true,
      intervalMonths: a.interval_months,
      intervalHours: a.interval_hours,
      lastDoneDate: i.lastDone?.date ?? null,
      lastDoneHours: i.lastDone?.hours ?? null,
      nextDueDate: i.calendar?.dueDate ?? null,
      nextDueHours: i.hours?.dueAt ?? null,
      notes: null,
      urgency: URGENCY_OF[i.status],
      meter: "tach",
      currentForItem: currentOn(snap, i, "tach"),
      currentEstimated: false,
      lastDoneForItem: i.lastDone?.hours ?? null,
      nextDueForItem: i.hours?.dueAt ?? null,
      hoursUnreliable: false,
      verifiedReport: Boolean(a.verified_report_page_id),
      verifiedReportAt: a.verified_at ?? null,
    });
  }
  return out;
}

// --- Public API (GET /api/v1/aircraft/{id}/airworthiness) ----------------------------

/** Ad row columns the API returns (plus what the engine needs). */
export type ApiAdRow = AdRow & { title?: string | null };

export type ApiDirective = {
  reference: string;
  title: string | null;
  kind: string;
  status: string;
  recurring: boolean;
  complied_date: string | null;
  complied_hours: number | null;
  next_due_date: string | null;
  next_due_hours: number | null;
  urgency: V1Urgency;
};
export type ApiInspection = {
  kind: string;
  label: string;
  regulatory: boolean;
  last_done_date: string | null;
  last_done_hours: number | null;
  next_due_date: string | null;
  next_due_hours: number | null;
  meter: MeterName;
  urgency: V1Urgency;
};
export type ApiSummary = {
  /** @deprecated Same value as nothing_overdue. Kept until integrators have moved (M3); see the Deprecation header. */
  airworthy: boolean;
  nothing_overdue: boolean;
  overdue: number;
  due_soon: number;
};
export type ApiDueBody = {
  /** The calendar date (YYYY-MM-DD, the owner's time zone) the status was worked out for. */
  as_of: string;
  summary: ApiSummary;
  airworthiness_directives: ApiDirective[];
  inspections: ApiInspection[];
};

/**
 * The due part of the airworthiness response, from the engine. Every AD row is listed as before;
 * one the engine does not track (complied once, not open) or that does not apply (Does not apply,
 * Superseded) has the urgency `none` and its stored next due. Hours limits are on the meter's
 * current face, the scale of current_hours. `airworthy` keeps its old meaning, "nothing in this
 * response is overdue", which is exactly `nothing_overdue`. Counts cover the directives and
 * inspections in the response.
 */
export function apiDueBody(snap: StatusBody, input: DueInput): ApiDueBody {
  const byKey = itemsByKey(snap);
  const directives: ApiDirective[] = ((input.ad_compliance ?? []) as ApiAdRow[]).map((a) => {
    const i = AD_NOT_APPLYING.has(a.status) ? undefined : byKey.get(`ad:${a.id}`);
    return {
      reference: a.reference,
      title: a.title ?? null,
      kind: a.kind,
      status: a.status,
      recurring: a.recurring,
      complied_date: a.complied_date,
      complied_hours: a.complied_hours,
      next_due_date: i ? i.calendar?.dueDate ?? null : a.next_due_date ?? null,
      next_due_hours: i ? faceDue(snap, i) : a.next_due_hours ?? null,
      urgency: i ? URGENCY_OF[i.status] : "none",
    };
  });
  const inspections: ApiInspection[] = ((input.maintenance_item ?? []) as MxRow[]).flatMap((m) => {
    const i = byKey.get(`mx:${m.id}`);
    if (!i) return [];
    return [{
      kind: m.kind,
      label: m.label,
      regulatory: m.regulatory,
      last_done_date: i.lastDone?.date ?? null,
      last_done_hours: i.lastDone?.hours ?? null,
      next_due_date: i.calendar?.dueDate ?? null,
      next_due_hours: faceDue(snap, i),
      meter: i.hours?.meter ?? defaultMeter(m.kind, m.meter),
      urgency: URGENCY_OF[i.status],
    }];
  });
  const all = [...directives, ...inspections];
  const overdue = all.filter((x) => x.urgency === "overdue").length;
  const dueSoon = all.filter((x) => x.urgency === "due_soon").length;
  return {
    as_of: snap.today,
    summary: { airworthy: overdue === 0, nothing_overdue: overdue === 0, overdue, due_soon: dueSoon },
    airworthiness_directives: directives,
    inspections,
  };
}

/** v1 summary counts (lib/status.ts summarizeStatusItems) over adapted items. */
export function v1Summary(items: Pick<StatusItem, "urgency">[]) {
  return {
    overdue: items.filter((s) => s.urgency === "overdue").length,
    due: items.filter((s) => s.urgency === "due_soon").length,
    current: items.filter((s) => s.urgency === "upcoming").length,
    unknown: items.filter((s) => s.urgency === "none").length,
  };
}

/**
 * The same counts straight from a snapshot, over the v1 list's scope: every due item but documents and the
 * directives that do not apply.
 */
export function v1SummaryOf(snap: StatusBody, input: DueInput) {
  const skip = notApplyingKeys(input);
  return v1Summary(snap.items.filter((i) => i.source !== "document" && !skip.has(i.key)).map((i) => ({ urgency: URGENCY_OF[i.status] })));
}
