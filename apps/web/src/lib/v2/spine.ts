// The Spine's interaction model (03 §7.2, 08 C-BOOKS-03), pure so the keyboard and the pointer share it and the
// node tests can pin it. Dates are YYYY-MM-DD calendar days.

const DAY = 86_400_000;
const dayOf = (d: string) => Date.parse(`${d}T00:00:00Z`) / DAY;
const isoOf = (n: number) => new Date(Math.round(n) * DAY).toISOString().slice(0, 10);

/** Calendar months later (or earlier), clamped to the month's last day. */
export function addMonthsIso(d: string, months: number): string {
  const [y, m, day] = d.split("-").map(Number);
  const idx = y * 12 + (m - 1) + months;
  const ny = Math.floor(idx / 12);
  const nm = idx - ny * 12 + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/** `/aircraft/{id}` from any href under it, so the strip can build its own map and Plan ahead links. */
export function aircraftBase(href: string): string {
  const m = /^(\/aircraft\/[^/?#]+)/.exec(href);
  return m ? m[1] : "";
}

/**
 * Where a click (or Enter on the cursor) at `date` goes: before or on today, the map at ±2 years around it; after
 * today, Plan ahead with the marker at that date (03 §7.2, M3).
 */
export function spineClickHref(base: string, date: string, today: string): string {
  if (date > today) return `${base}/status/plan?date=${date}`;
  return `${base}/logbooks/map?from=${addMonthsIso(date, -24)}&to=${addMonthsIso(date, 24)}`;
}

/** A dragged (or Shift+Enter) range opens the map with it; ranges under a year snap to one year around their middle. */
export function spineRangeHref(base: string, a: string, b: string): string {
  let [from, to] = a <= b ? [a, b] : [b, a];
  if (dayOf(to) - dayOf(from) < 365) {
    const mid = (dayOf(from) + dayOf(to)) / 2;
    from = isoOf(mid - 182);
    to = isoOf(mid + 183);
  }
  return `${base}/logbooks/map?from=${from}&to=${to}`;
}

export type SpineBounds = { start: string; today: string; end: string };

/**
 * The date cursor's next position (03 §7.2): Left and Right move a year before today and a month after it; Shift
 * moves five years (six months after today); Home goes to the start of life, End to today. Starts at today. Null for
 * keys the cursor does not use.
 */
export function moveSpineCursor(cursor: string | null, key: string, shift: boolean, b: SpineBounds): string | null {
  const at = cursor ?? b.today;
  const clamp = (d: string) => (d < b.start ? b.start : d > b.end ? b.end : d);
  if (key === "Home") return b.start;
  if (key === "End") return b.today;
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  if (cursor == null) return b.today;
  const dir = key === "ArrowRight" ? 1 : -1;
  // After today (or stepping off today into the future) the step is months; before, years.
  const ahead = at > b.today || (at === b.today && dir > 0);
  const months = ahead ? (shift ? 6 : 1) : shift ? 60 : 12;
  let next = addMonthsIso(at, dir * months);
  // Never jump over today: the cursor stops on it when a step would cross it.
  if ((at < b.today && next > b.today) || (at > b.today && next < b.today)) next = b.today;
  return clamp(next);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The cursor's readout (03 §7.2 hover tooltip): "Mar 2011" before today, "Mar 1, 2027" ahead of it. */
export function spineDateLabel(date: string, today: string): string {
  const mon = MONTHS[Number(date.slice(5, 7)) - 1];
  return date > today ? `${mon} ${Number(date.slice(8, 10))}, ${date.slice(0, 4)}` : `${mon} ${date.slice(0, 4)}`;
}
