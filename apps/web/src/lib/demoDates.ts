// The demo aircraft N734DM's story is written as of DEMO_ANCHOR (M7). Seeding it later moves every date from
// DEMO_PIVOT on forward by the days since the anchor, so the demo reads the same on any day: the same items overdue
// and due soon rather than everything lapsed. The 1978-2011 history keeps its dates. scripts/seed-demo.sql
// (pg_temp.demo_day) and scripts/seed-demo-pages.ts must agree, and test/demo-dates.test.ts pins both.

export const DEMO_ANCHOR = "2026-11-18";
export const DEMO_PIVOT = "2019-01-01";

const DAY = 86_400_000;
const dayNum = (d: string) => Date.parse(`${d}T00:00:00Z`) / DAY;

/** Days the story moves forward when seeded on `today` (never backwards). */
export function demoShiftDays(today: string): number {
  return Math.max(0, Math.round(dayNum(today) - dayNum(DEMO_ANCHOR)));
}

/** A story date as seeded on `today`. */
export function demoDay(d: string, today: string): string {
  if (d < DEMO_PIVOT) return d;
  return new Date((dayNum(d) + demoShiftDays(today)) * DAY).toISOString().slice(0, 10);
}

/** An ISO timestamp moved by the same number of days. */
export function demoTimestamp(ts: string, today: string): string {
  return new Date(Date.parse(ts) + demoShiftDays(today) * DAY).toISOString().replace(".000Z", "Z");
}

/** An existing-entry key (`book:YYYY-MM-DD`) with its date moved; other keys (`new:...`) are ids, unchanged. */
export function demoKey(key: string, today: string): string {
  const m = /^(airframe|engine|prop|avionics):(\d{4}-\d{2}-\d{2})$/.exec(key);
  return m ? `${m[1]}:${demoDay(m[2], today)}` : key;
}

/**
 * The airframe annual seed-demo.sql writes at tach 4168.3, dated 2025-07-20 in the story. seed-demo-pages reads its
 * stored date back so both scripts use the shift the SQL actually applied, even if they run on different days.
 */
export const DEMO_REFERENCE = { date: "2025-07-20", tach: 4168.3, description: "Annual inspection." } as const;

/** The `today` the SQL seed ran with, from the reference entry's stored date (the inverse of demoDay). */
export function seededToday(storedReferenceDate: string): string {
  const shift = Math.max(0, Math.round(dayNum(storedReferenceDate) - dayNum(DEMO_REFERENCE.date)));
  return new Date((dayNum(DEMO_ANCHOR) + shift) * DAY).toISOString().slice(0, 10);
}
