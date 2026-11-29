// ===========================================================================
// Maintenance updater: runs maintenance-event extraction over owner-confirmed
// entries and advances the forecast's last-done data from the logs.
//
// M9: auto-populate stays, but the model only says WHICH
// item a cited entry completed. The date and hours always come from that
// entry's stored, owner-confirmed values (entry_date, tach or hobbs), never
// from what the model read or wrote; an event that cites no entry from the
// batch is dropped; a date in the future (anywhere on Earth) is rejected; and
// every bound completion is recorded as an item_completion row (source
// 'extraction', linked to the entry) so the item's history shows where it came
// from. The item's last_done_* only moves forward to the latest bound date, and
// a known standard item seen for the first time is created from it. Only the standard kinds bind: a custom item's
// kind is 'other', and an 'other' event can't say WHICH custom item it means, so it is never written. An item that
// counts hours is never advanced from an entry with no stored reading on its meter (its countdown would be lost).
// Best-effort;
// the caller wraps it so a failure never blocks anything else.
// ===========================================================================

import { lastAiModel } from "./aiContext";
import { aiProvenance } from "./promptSafety";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import {
  extractMaintenanceFromEntries,
  type MaintenanceEntryInput,
  type MaintenanceEvent,
} from "./maintenance";
import { STANDARD_ITEMS, maintenanceNextDue } from "@/lib/maintenance";
import { safeIsoDate } from "./date";

type Client = SupabaseClient<Database>;
type Meter = "tach" | "hobbs";

/** Below this the model is guessing; the event is ignored. */
export const MIN_EVENT_CONFIDENCE = 0.4;

/**
 * The latest calendar date anywhere on Earth right now (UTC+14). A completion dated after it cannot have happened
 * yet, whatever the owner's time zone, so it is a misread (or printed text on the page) and is rejected.
 */
export function latestPossibleToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 14 * 3600_000).toISOString().slice(0, 10);
}

export type ExistingItem = {
  id: string;
  kind: string;
  meter?: string | null;
  interval_months: number | null;
  interval_hours: number | null;
  last_done_date: string | null;
};

/** One completion, bound to the entry it cites: the entry's stored date and meter reading, not the model's. */
export type BoundCompletion = { kind: string; entryId: string; date: string; hours: number | null; meter: Meter | null };

export type MaintenancePlan = {
  completions: BoundCompletion[];
  /** Items whose last-done moves forward to their latest bound completion. */
  advance: { item: ExistingItem; latest: BoundCompletion }[];
  /** Standard kinds with no item yet: created from their latest bound completion. */
  create: { kind: string; latest: BoundCompletion }[];
  rejected: { kind: string; entryId: string | null; reason: "no_entry" | "no_date" | "future_date" | "low_confidence" | "unknown_kind" | "ambiguous_kind" | "no_hours" }[];
};

/** The meter an item counts. Tach unless the item says hobbs (maintenance_item.meter). */
const meterOf = (item: Pick<ExistingItem, "meter"> | undefined): Meter => (item?.meter === "hobbs" ? "hobbs" : "tach");

/**
 * Pure: binds each detected event to the entry it cites and decides what to write. The model's own `date` and
 * `hours` are ignored on purpose (M9): a misread year or printed text on a scanned page must not move a due date.
 */
export function planMaintenanceUpdates(
  events: MaintenanceEvent[],
  entries: MaintenanceEntryInput[],
  items: ExistingItem[],
  today: string = latestPossibleToday(),
): MaintenancePlan {
  const entryById = new Map(entries.map((e) => [e.entry_id, e]));
  const known = new Map(STANDARD_ITEMS.map((s) => [s.kind, s]));
  // Only standard kinds bind. Custom items all share kind 'other', so an 'other' event could land on any of them.
  const itemsByKind = new Map<string, ExistingItem[]>();
  for (const m of items) if (known.has(m.kind)) itemsByKind.set(m.kind, [...(itemsByKind.get(m.kind) ?? []), m]);
  const itemByKind = new Map([...itemsByKind].filter(([, list]) => list.length === 1).map(([k, list]) => [k, list[0]]));
  const plan: MaintenancePlan = { completions: [], advance: [], create: [], rejected: [] };
  const seen = new Set<string>();

  for (const e of events) {
    const entryId = typeof e.entry_id === "string" ? e.entry_id.trim().replace(/^\[|\]$/g, "") : "";
    if (!e.kind || !(e.confidence >= MIN_EVENT_CONFIDENCE)) {
      plan.rejected.push({ kind: e.kind ?? "", entryId: entryId || null, reason: "low_confidence" });
      continue;
    }
    const std = known.get(e.kind);
    if (!std) {
      plan.rejected.push({ kind: e.kind, entryId: entryId || null, reason: "unknown_kind" });
      continue;
    }
    if ((itemsByKind.get(e.kind)?.length ?? 0) > 1) {
      plan.rejected.push({ kind: e.kind, entryId: entryId || null, reason: "ambiguous_kind" });
      continue;
    }
    const item = itemByKind.get(e.kind);
    const entry = entryById.get(entryId);
    if (!entry) {
      plan.rejected.push({ kind: e.kind, entryId: entryId || null, reason: "no_entry" });
      continue;
    }
    const date = safeIsoDate(entry.date);
    if (!date) {
      plan.rejected.push({ kind: e.kind, entryId, reason: "no_date" });
      continue;
    }
    if (date > today) {
      plan.rejected.push({ kind: e.kind, entryId, reason: "future_date" });
      continue;
    }
    const meter = meterOf(item);
    const reading = meter === "hobbs" ? entry.hobbs : entry.tach;
    const hours = typeof reading === "number" && Number.isFinite(reading) ? reading : null;
    const countsHours = (item ? item.interval_hours : std.interval_hours) != null;
    if (countsHours && hours == null) {
      plan.rejected.push({ kind: e.kind, entryId, reason: "no_hours" });
      continue;
    }
    const key = `${e.kind}|${entryId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    plan.completions.push({ kind: e.kind, entryId, date, hours, meter: hours == null ? null : meter });
  }

  const latestByKind = new Map<string, BoundCompletion>();
  for (const c of plan.completions) {
    const cur = latestByKind.get(c.kind);
    if (!cur || c.date > cur.date) latestByKind.set(c.kind, c);
  }
  for (const [kind, latest] of latestByKind) {
    const item = itemByKind.get(kind);
    if (item) {
      if (!item.last_done_date || latest.date > item.last_done_date) plan.advance.push({ item, latest });
    } else plan.create.push({ kind, latest });
  }
  return plan;
}

export async function applyMaintenanceFromEntries(
  supabase: Client,
  aircraftId: string,
  entries: MaintenanceEntryInput[],
  userId?: string,
): Promise<{ updated: number; detected: number; recorded: number; rejected: number }> {
  if (entries.length === 0) return { updated: 0, detected: 0, recorded: 0, rejected: 0 };

  const events = await extractMaintenanceFromEntries(entries);
  if (events.length === 0) return { updated: 0, detected: 0, recorded: 0, rejected: 0 };

  const { data: items } = await supabase
    .from("maintenance_item")
    .select("id, kind, meter, interval_months, interval_hours, last_done_date")
    .eq("aircraft_id", aircraftId);
  const plan = planMaintenanceUpdates(events, entries, (items ?? []) as ExistingItem[]);

  let changed = 0;
  // The item's last-done / next-due now come from this scan (0227); a later edit by anyone else clears these.
  const itemProvenance = { ...aiProvenance(lastAiModel(), "maintenance"), ai_updated_at: new Date().toISOString() };
  // Completions only ever carry a standard kind held by at most one item (planMaintenanceUpdates rejects the rest).
  const kindCount = new Map<string, number>();
  for (const m of items ?? []) kindCount.set(m.kind, (kindCount.get(m.kind) ?? 0) + 1);
  const itemIdByKind = new Map((items ?? []).filter((m) => kindCount.get(m.kind) === 1).map((m) => [m.kind, m.id]));
  for (const { item, latest } of plan.advance) {
    const due = maintenanceNextDue({
      kind: item.kind,
      interval_months: item.interval_months,
      interval_hours: item.interval_hours,
      last_done_date: latest.date,
      last_done_hours: latest.hours,
    });
    const { error } = await supabase
      .from("maintenance_item")
      .update({
        last_done_date: latest.date,
        last_done_hours: latest.hours,
        next_due_date: due.next_due_date,
        next_due_hours: due.next_due_hours,
        ...itemProvenance,
      })
      .eq("id", item.id);
    if (!error) changed++;
  }
  for (const { kind, latest } of plan.create) {
    const std = STANDARD_ITEMS.find((s) => s.kind === kind)!;
    const due = maintenanceNextDue({
      kind: std.kind,
      interval_months: std.interval_months,
      interval_hours: std.interval_hours,
      last_done_date: latest.date,
      last_done_hours: latest.hours,
    });
    const { data, error } = await supabase
      .from("maintenance_item")
      .insert({
        aircraft_id: aircraftId,
        kind: std.kind,
        label: std.label,
        regulatory: std.regulatory,
        interval_months: std.interval_months,
        interval_hours: std.interval_hours,
        last_done_date: latest.date,
        last_done_hours: latest.hours,
        next_due_date: due.next_due_date,
        next_due_hours: due.next_due_hours,
        ...itemProvenance,
      })
      .select("id")
      .single();
    if (!error && data) {
      changed++;
      itemIdByKind.set(kind, data.id);
    }
  }

  // Every bound completion becomes a stop in the item's history. One row per (entry, item): a rescan of the same
  // entries hits item_completion_entry_uniq (23505) and is a no-op.
  let recorded = 0;
  for (const c of plan.completions) {
    const itemId = itemIdByKind.get(c.kind);
    if (!itemId) continue;
    const { error } = await supabase.from("item_completion").insert({
      aircraft_id: aircraftId,
      maintenance_item_id: itemId,
      log_entry_id: c.entryId,
      done_date: c.date,
      done_hours: c.hours,
      meter: c.meter,
      source: "extraction",
      created_by: userId ?? null,
      ...aiProvenance(lastAiModel(), "maintenance"),
    });
    if (!error) recorded++;
  }
  return { updated: changed, detected: events.length, recorded, rejected: plan.rejected.length };
}
