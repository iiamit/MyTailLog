import type { StatusBody } from "./engine";
import { oldestOverdue } from "./engine";

/** The worst status an aircraft has, as the phones' Hangar sorts and marks it (06 M-HANGAR-01, owner decision 8). */
export type HangarLevel = "overdue" | "due_soon" | "ok" | "unknown";

/** One Hangar row's status: the Verdict sentence, the worst mark, and the item that lapsed longest ago. */
export type HangarSummaryRow = {
  id: string;
  level: HangarLevel;
  verdict: string | null;
  oldestOverdue: string | null;
  counts: { overdue: number; dueSoon: number } | null;
};

/** Sort order for the levels: overdue first, unknown last. */
export const LEVEL_RANK: Record<HangarLevel, number> = { overdue: 0, due_soon: 1, ok: 2, unknown: 3 };

/**
 * The worst status in a computed snapshot. Setup (nothing tracked yet) and a snapshot with no dated item are
 * "unknown": the phone can't say the aircraft is fine when nothing on it has a record.
 */
export function hangarLevel(snap: StatusBody): HangarLevel {
  if (snap.situation === "setup") return "unknown";
  if (snap.counts.overdue > 0) return "overdue";
  if (snap.counts.dueSoon > 0) return "due_soon";
  return snap.items.some((i) => i.status === "current") ? "ok" : "unknown";
}

/** A Hangar row from the same snapshot Status shows; null `snap` is an aircraft whose status couldn't be computed. */
export function hangarSummaryRow(id: string, snap: StatusBody | null | undefined): HangarSummaryRow {
  if (!snap) return { id, level: "unknown", verdict: null, oldestOverdue: null, counts: null };
  const level = hangarLevel(snap);
  const overdue = snap.items.filter((i) => i.status === "overdue");
  return {
    id,
    level,
    verdict: snap.verdict.text || null,
    oldestOverdue: level === "overdue" && overdue.length ? oldestOverdue(overdue).label : null,
    counts: { overdue: snap.counts.overdue, dueSoon: snap.counts.dueSoon },
  };
}
