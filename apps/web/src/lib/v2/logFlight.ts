/**
 * W-ADD-01 Log a flight / Add oil: the rules behind the dialog, kept pure so they are tested without a browser.
 * - "What moves": each hours item counted on the meter the owner typed, before and after (only items whose left
 *   value changes). The engine counts on the stitched meter; a new face reading moves every count by the same delta.
 * - The lower-reading warning: a value below the last reading needs "Save anyway" (or a meter replacement).
 */
import type { DueItem, MeterName, MeterView } from "@/lib/due/engine";

export type FlightInput = { tach: number | null; hobbs: number | null };
export type Moved = { key: string; label: string; meter: MeterName; before: number; after: number };

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Parses a meter field: blank is null, otherwise a finite non-negative number with at most one decimal kept. */
export function parseMeter(raw: string): number | null | "invalid" {
  const s = raw.trim().replace(",", ".");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? round1(n) : "invalid";
}

/** The stepper: ±0.1 from the field's value, or from the last reading when the field is blank. Never below 0. */
export function stepMeter(value: number | null, last: number | null, by: number): number {
  return Math.max(0, round1((value ?? last ?? 0) + by));
}

export function validateFlight(input: FlightInput): string | null {
  return input.tach == null && input.hobbs == null ? "Enter the tach, the hobbs, or both." : null;
}

/** The first meter typed lower than its last reading, with that reading, or null. */
export function lowerReading(
  meters: Partial<Record<MeterName, Pick<MeterView, "face" | "asOf">>>,
  input: FlightInput,
): { meter: "tach" | "hobbs"; last: number; asOf: string | null } | null {
  for (const m of ["tach", "hobbs"] as const) {
    const v = input[m];
    const last = meters[m]?.face;
    if (v != null && last != null && v < last) return { meter: m, last, asOf: meters[m]?.asOf ?? null };
  }
  return null;
}

/** Hours items whose left value changes with this reading, before → after (hours remaining; negative is over). */
export function whatMoves(
  meters: Partial<Record<MeterName, Pick<MeterView, "face">>>,
  items: Pick<DueItem, "key" | "label" | "hours">[],
  input: FlightInput,
): Moved[] {
  const out: Moved[] = [];
  for (const it of items) {
    const h = it.hours;
    if (!h || (h.meter !== "tach" && h.meter !== "hobbs")) continue;
    const typed = input[h.meter];
    const face = meters[h.meter]?.face;
    if (typed == null || face == null) continue;
    const delta = round1(typed - face);
    if (delta === 0) continue;
    out.push({ key: it.key, label: it.label, meter: h.meter, before: round1(h.remaining), after: round1(h.remaining - delta) });
  }
  return out.sort((a, b) => a.after - b.after);
}

/** "9.7 h away" / "2.3 h over". */
export function leftWords(remaining: number): string {
  const v = Math.abs(remaining).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return remaining < 0 ? `${v} h over` : `${v} h away`;
}

/** The preview line of one moved item (04 W-ADD-01): "Oil change: 12.0 h away, now 10.5 h away". */
export function movedLine(m: Moved): string {
  return `${m.label}: ${leftWords(m.before)}, now ${leftWords(m.after)}`;
}

/** The toast after saving: "Saved. Oil change now 7.3 h away." (the item that came closest), or "Saved." */
export function savedMessage(moved: Moved[]): string {
  const first = moved[0];
  return first ? `Saved. ${first.label} now ${leftWords(first.after)}.` : "Saved.";
}

/** Oil added: the segmented control's choices (04 W-ADD-01) and the number it stands for. */
export const OIL_CHOICES = ["0", "1", "2", "other"] as const;
export type OilChoice = (typeof OIL_CHOICES)[number];
export function oilQuarts(choice: OilChoice, other: string): number | null | "invalid" {
  if (choice !== "other") return Number(choice);
  const n = Number(other.trim().replace(",", "."));
  return other.trim() && Number.isFinite(n) && n > 0 && n <= 20 ? Math.round(n * 4) / 4 : "invalid";
}
