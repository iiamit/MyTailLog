import type { AdStatus } from "@/lib/database.types";
import { addMonths } from "@/lib/due/engine";

export const AD_STATUS_LABEL: Record<AdStatus, string> = {
  open: "Open",
  complied: "Complied (CW)",
  previously_complied: "Previously complied (PCW)",
  not_applicable: "Does not apply (DNA)",
  superseded: "Superseded",
};

// Days-until / hours-until thresholds for the "due soon" bucket.
export const DUE_SOON_DAYS = 90;
export const DUE_SOON_HOURS = 10;
export const VOR_DUE_SOON_DAYS = 5;

export function dueSoonDaysForKind(kind: string, fallback = DUE_SOON_DAYS): number {
  return kind === "vor" ? VOR_DUE_SOON_DAYS : fallback;
}

/**
 * Add whole calendar months to an ISO date (YYYY-MM-DD), UTC: same day of month,
 * clamped to month end (09 §3.2), so Aug 31 + 6 months is the end of February,
 * never early March. One implementation, shared with the due engine and the SQL
 * `record_ad_compliance` (migration 0124) and Kotlin `Dates.addMonths`.
 */
export { addMonths };

export type NextDue = { next_due_date: string | null; next_due_hours: number | null };

/**
 * Next-due for a recurring AD/SB, from the last compliance plus the interval.
 * Only meaningful once complied; otherwise null (an open item is due now).
 */
export function computeNextDue(p: {
  recurring: boolean;
  status: AdStatus;
  complied_date: string | null;
  complied_hours: number | null;
  interval_months: number | null;
  interval_hours: number | null;
}): NextDue {
  if (!p.recurring || p.status !== "complied") {
    return { next_due_date: null, next_due_hours: null };
  }
  return {
    next_due_date:
      p.complied_date && p.interval_months
        ? addMonths(p.complied_date, p.interval_months)
        : null,
    next_due_hours:
      p.complied_hours != null && p.interval_hours != null
        ? Math.round((p.complied_hours + p.interval_hours) * 10) / 10
        : null,
  };
}

export type Urgency = "overdue" | "due_soon" | "upcoming" | "none";

/**
 * Urgency of a next-due, comparing against today and the aircraft's current
 * hours. "Overdue" if either the calendar or hours limit has passed; "due soon"
 * within the thresholds above. Returns "none" without a schedule or required
 * meter reading, unless a known limit already establishes an alert.
 */
export function urgencyOf(
  r: { next_due_date: string | null; next_due_hours: number | null },
  currentHours: number | null,
  today: Date = new Date(),
  dueSoonDays = DUE_SOON_DAYS,
): Urgency {
  const todayStr = today.toISOString().slice(0, 10);
  let overdue = false;
  let soon = false;

  if (r.next_due_date) {
    if (r.next_due_date < todayStr) {
      overdue = true;
    } else {
      const days =
        (Date.parse(r.next_due_date + "T00:00:00Z") -
          Date.parse(todayStr + "T00:00:00Z")) /
        86_400_000;
      if (days <= dueSoonDays) soon = true;
    }
  }
  if (r.next_due_hours != null && currentHours != null) {
    if (r.next_due_hours <= currentHours) overdue = true;
    else if (r.next_due_hours - currentHours <= DUE_SOON_HOURS) soon = true;
  }

  if (overdue) return "overdue";
  if (soon) return "due_soon";
  if (r.next_due_hours != null && currentHours == null) return "none";
  if (r.next_due_date || r.next_due_hours != null) return "upcoming";
  return "none";
}

// Shared urgency badge presentation.
export const URGENCY_STYLE: Record<Exclude<Urgency, "none">, string> = {
  overdue: "border border-annun-red/40 bg-(--red-bg) text-annun-red",
  due_soon: "border border-annun-amber/40 bg-(--amb-bg) text-annun-amber",
  upcoming: "border border-line bg-panel2 text-dim",
};
export function urgencyLabel(u: Exclude<Urgency, "none">): string {
  return u === "overdue" ? "OVERDUE" : u === "due_soon" ? "due soon" : "current";
}

/** Human "next due" text from a next-due date/hours vs current hours. */
export function dueText(
  nextDueDate: string | null,
  nextDueHours: number | null,
  currentHours: number | null,
): string | null {
  const parts: string[] = [];
  if (nextDueDate) {
    const today = new Date().toISOString().slice(0, 10);
    const days = Math.round(
      (Date.parse(nextDueDate + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86_400_000,
    );
    parts.push(days < 0 ? `${-days}d overdue` : days === 0 ? "due today" : `in ${days}d (${nextDueDate})`);
  }
  if (nextDueHours != null) {
    if (currentHours != null) {
      const h = Math.round((nextDueHours - currentHours) * 10) / 10;
      parts.push(h < 0 ? `${-h} hrs over` : `${h} hrs left`);
    } else {
      parts.push(`at ${nextDueHours} hrs`);
    }
  }
  return parts.length ? parts.join(" · ") : null;
}
