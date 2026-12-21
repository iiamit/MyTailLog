// Status display helpers for web screens. Due rules live in lib/due/engine.ts;
// lib/due/v1.ts adapts the engine result to StatusItem for existing web screens.
import { dueSoonDaysForKind, DUE_SOON_HOURS, type Urgency } from "./compliance";
import type { Meter } from "./hobbsTach";

export type StatusItem = {
  id: string;
  source: "maintenance" | "ad";
  label: string;
  kind: string;
  regulatory: boolean;
  intervalMonths: number | null;
  intervalHours: number | null;
  lastDoneDate: string | null;
  lastDoneHours: number | null;
  nextDueDate: string | null;
  nextDueHours: number | null;
  notes: string | null;
  urgency: Urgency;
  // Which meter this item's hour-countdown uses, and the current value in it.
  // Regulatory items (100-hr, annual) run on tach; usage items (oil, advisory)
  // run on hobbs — the meter they're recorded and flown against.
  meter: Meter;
  currentForItem: number | null;
  currentEstimated: boolean;
  // Last-done and next-due expressed on the item's countdown METER — anchored to
  // the reading at the last-done date, so oil advances on hobbs even when its
  // last-done was recorded in tach. Use these (not lastDoneHours/nextDueHours,
  // which are the raw stored scalars) for the hours countdown + display.
  lastDoneForItem: number | null;
  nextDueForItem: number | null;
  // True when last-done sits above every current reading (a meter/origin
  // mismatch) → the hours countdown can't be trusted; show "check last-done".
  hoursUnreliable: boolean;
  // True for an AD corroborated by a scanned A&P compliance report.
  verifiedReport: boolean;
  verifiedReportAt: string | null;
};

/** Per-item overrides win; oil defaults to Hobbs, other maintenance to tach. */
export function meterForItem(kind: string, override?: Meter | null): Meter {
  return override ?? (kind === "oil_change" ? "hobbs" : "tach");
}

export function summarizeStatusItems(items: StatusItem[]) {
  return {
    overdue: items.filter((s) => s.urgency === "overdue").length,
    due: items.filter((s) => s.urgency === "due_soon").length,
    current: items.filter((s) => s.urgency === "upcoming").length,
    unknown: items.filter((s) => s.urgency === "none").length,
  };
}

export const URGENCY_RANK: Record<Urgency, number> = {
  overdue: 0,
  due_soon: 1,
  upcoming: 2,
  none: 3,
};

/** Sort by urgency (overdue first), then soonest next-due date. */
export function sortStatusItems<T extends { urgency: Urgency; nextDueDate: string | null }>(
  list: T[],
): T[] {
  return [...list].sort(
    (a, b) =>
      URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency] ||
      (a.nextDueDate ?? "9999").localeCompare(b.nextDueDate ?? "9999"),
  );
}

/** Whole days from today until a date (negative = overdue). */
export function daysUntil(dateStr: string | null, today = new Date()): number | null {
  if (!dateStr) return null;
  const d = Date.parse(dateStr + "T00:00:00Z");
  const t = Date.parse(today.toISOString().slice(0, 10) + "T00:00:00Z");
  return Math.round((d - t) / 86_400_000);
}

/** Hours remaining until an hour-based due (negative = overdue). */
export function hoursRemaining(
  nextDueHours: number | null,
  currentHours: number | null,
): number | null {
  if (nextDueHours == null || currentHours == null) return null;
  return Math.round((nextDueHours - currentHours) * 10) / 10;
}

/** Keep both limits visible, with the breached or soon-due limit first. */
export function statusCountdown(item: StatusItem, today = new Date()) {
  const days = daysUntil(item.nextDueDate, today);
  const hours = item.hoursUnreliable ? null : hoursRemaining(item.nextDueForItem, item.currentForItem);
  const hoursFirst = hours != null && (days == null ||
    (days >= 0 && hours <= 0) ||
    (days > dueSoonDaysForKind(item.kind) && hours <= DUE_SOON_HOURS));
  const dateText = days == null ? null : days < 0 ? `${-days}d over` : days === 0 ? "due today" : `${days}d`;
  const hoursText = item.hoursUnreliable ? "check reading"
    : hours == null ? item.nextDueForItem != null ? "hours unknown" : null
    : hours < 0 ? `${-hours}h over` : hours === 0 ? "0h due" : `${hours}h`;
  return {
    days, hours,
    unit: hoursFirst ? "hours" : days != null ? "days" : null,
    text: (hoursFirst ? [hoursText, dateText] : [dateText, hoursText]).filter(Boolean).join(" · ") || "—",
  };
}
