// Seeded random inputs for the due engine parity fuzz (TST-07, fixtures/README.md "due-fuzz.json").
// build-due-fixtures.ts runs the TypeScript engine on every input and writes the full body; the Kotlin port
// (apps/core/domain DueFixturesTest) must return the same body for every case, field for field, both ways.
//
// The inputs stay inside the domain the database allows (valid YYYY-MM-DD dates, whole months and days, meter
// values to 0.1 h, ASCII labels, unique ids) and lean on the edges the curated cases cannot all cover: month-end and
// Feb 29 todays, meter resets with and without a prior value, both-limit items, trust mixes (ai_read, confirmed,
// signed, replaced), completions with and without entries, ADs and documents of every kind, planned visits in every
// state, buyer rooms, squawks, and `expected_hours_per_week` null, 0 or high.
//
// Case i depends only on (SEED, i), so a failing case can be rebuilt from its name alone.
import type {
  DueInput, MaintenanceItemRow, AdComplianceRow, DocumentRow, ItemCompletionRow, LogEntryRow, HoursReadingRow,
  MeterResetRow, PlannedVisitRow, PlannedVisitItemRow, ServiceProviderRow, PageRow, MeterName,
} from "../../../apps/web/src/lib/due/engine";

export const FUZZ_SEED = 20261128;
export const FUZZ_COUNT = 2000;

/** mulberry32: small, fast, and the same in every JavaScript runtime. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY = 86_400_000;
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => iso(ms(d) + n * DAY);
const r1 = (x: number) => Math.round(x * 10) / 10;

type Plan = { date: string; hoursPerWeek: number | null };
export type FuzzCase = { name: string; today: string; input: DueInput & { _plan?: Plan } };

const KINDS = ["annual", "hundred_hour", "transponder", "pitot_static", "elt", "elt_battery", "vor", "oil_change", "engine_tbo", "prop_overhaul", "custom"];
const STD: Record<string, [string, boolean, number | null, number | null]> = {
  annual: ["Annual inspection (91.409)", true, 12, null],
  hundred_hour: ["100-hour inspection (91.409)", true, null, 100],
  transponder: ["Transponder test (91.413)", true, 24, null],
  pitot_static: ["Pitot-static / altimeter (91.411)", true, 24, null],
  elt: ["ELT inspection (91.207)", true, 12, null],
  elt_battery: ["ELT battery", true, null, null],
  vor: ["VOR check (91.171) - IFR", true, 1, null],
  oil_change: ["Oil change", false, null, 50],
  engine_tbo: ["Engine TBO (advisory)", false, null, 2000],
  prop_overhaul: ["Propeller overhaul (advisory)", false, 72, null],
  custom: ["Seat belts", false, 6, null],
};
const CUSTOM_LABELS = ["Seat belts", "battery check", "Wheel bearings", "ELT remote", "Paint touch-up", "Fire extinguisher", "X"];
const PHRASES = ["Annual inspection completed", "100 hr inspection", "Oil and filter changed", "Changed the engine oil",
  "Replaced tire", "one hundred hour insp", "annual insp IAW part 43", "Oil service", "Removed and replaced magneto"];
const BOOKS = ["airframe", "engine", "prop", "avionics", "other"];
const SOURCES = ["manual", "manual", "manual", "tach_photo", "myflightbook", "api", "adsb_estimate"];
const SHOPS = ["mechanic", "avionics_shop", "engine_shop", "prop_shop", "self"];
const AIRPORTS = ["KBED", "kbed ", "KASH", " KORH", ""];

export function fuzzCase(i: number, seed = FUZZ_SEED): FuzzCase {
  const r = rng((seed ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0);
  const chance = (p: number) => r() < p;
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
  const maybe = <T>(p: number, v: () => T): T | null => (chance(p) ? v() : null);

  // Today: any day 2000–2030, a month end, or a Feb 29.
  const today = (() => {
    const u = r();
    if (u < 0.12) { const y = pick([2004, 2008, 2012, 2016, 2020, 2024, 2028]); return `${y}-02-29`; }
    if (u < 0.3) { const y = int(2000, 2030); const m = int(1, 12); return iso(Date.UTC(y, m, 0)); }
    return iso(Date.UTC(2000, 0, 1) + int(0, 11322) * DAY);
  })();
  const past = (maxDays: number) => addDays(today, -int(0, maxDays));
  const around = (days: number) => addDays(today, int(-days, days));

  // A flying curve the readings and entries sit on, so rates stay physical (0.05 to 1.6 h a day).
  const perDay = pick([0.05, 0.1, 0.3, 0.43, 0.8, 1.6]) * (0.8 + r() * 0.4);
  const t0 = r1(200 + r() * 6000);
  const hobbsAhead = r1(r() * 400);
  const tachOn = (d: string) => Math.max(0, r1(t0 + perDay * ((ms(d) - ms(today)) / DAY)));
  const hasHobbs = chance(0.6);

  const id = (p: string, n: number) => `${p}-${n}`;
  const logbook = BOOKS.filter(() => chance(0.75)).map((t) => ({ id: `lb-${t}`, type: t }));
  if (!logbook.length) logbook.push({ id: "lb-airframe", type: "airframe" });
  const page: PageRow[] = Array.from({ length: int(0, 4) }, (_, n) => ({
    id: id("pg", n), logbook_id: pick(logbook).id, page_sequence: chance(0.85) ? int(1, 120) : null,
    ...(chance(0.4) ? { extraction_status: pick(["extracted", "queued", "processing", "waiting_allowance", "failed", "pending"]) } : {}),
  }));

  const hours_reading: HoursReadingRow[] = Array.from({ length: pick([0, 1, 2, 3, 4, 6, 9]) }, (_, n) => {
    const d = past(chance(0.7) ? 120 : 500);
    const tach = chance(0.9) ? tachOn(d) + (chance(0.05) ? -r1(r() * 30) : 0) : null;
    const hobbs = hasHobbs && chance(0.8) ? (chance(0.08) && tach != null ? tach : r1(tachOn(d) + hobbsAhead)) : null;
    return { id: id("hr", n), reading_date: chance(0.04) ? null : d, tach: tach == null ? null : r1(tach), hobbs, airframe: chance(0.1) ? r1(tachOn(d) + 900) : null, source: pick(SOURCES) };
  });

  const meter_reset: MeterResetRow[] = chance(0.12)
    ? Array.from({ length: int(1, 2) }, () => ({
      meter: pick<MeterName>(["tach", "tach", "hobbs", "airframe"]), reset_date: past(700),
      prior_value: chance(0.5) ? r1(t0 - r() * 300) : null, new_value: r1(r() * 50),
    }))
    : [];

  const log_entry: LogEntryRow[] = Array.from({ length: pick([0, 0, 1, 2, 3, 5]) }, (_, n) => {
    const d = chance(0.06) ? null : past(900);
    const p = page.length && chance(0.7) ? pick(page) : null;
    return {
      id: id("e", n), logbook_id: p ? p.logbook_id : pick(logbook).id, page_id: p ? p.id : chance(0.1) ? "pg-missing" : null,
      entry_date: d, tach: d && chance(0.6) ? tachOn(d) : null, hobbs: d && hasHobbs && chance(0.3) ? r1(tachOn(d) + hobbsAhead) : null,
      trust: pick(["ai_read", "ai_read", "confirmed", "confirmed", "signed"] as const),
      replaced_by_entry_id: chance(0.12) ? "e-new" : null,
      signature_name: chance(0.3) ? pick(["M. Torres", "AeroCheck Instruments"]) : null,
      ...(chance(0.4) ? { entry_kind: pick(["annual", "oil_change", "hundred_hour", "repair"]) } : {}),
      ...(chance(0.6) ? { description: pick(PHRASES) } : {}),
      ...(chance(0.2) ? { work_performed: pick(PHRASES) } : {}),
    };
  });

  const service_provider: ServiceProviderRow[] = Array.from({ length: int(0, 3) }, (_, n) => ({
    id: id("sp", n), name: pick(["M. Torres", "AeroCheck Instruments", "Hangar 5"]),
    ...(chance(0.8) ? { kind: pick(SHOPS) } : {}), ...(chance(0.7) ? { airport: pick(AIRPORTS) } : {}),
    is_default: chance(0.5),
  }));
  const providerId = () => (service_provider.length && chance(0.4) ? pick(service_provider).id : null);

  // Maintenance items: each kind at most once, plus customs.
  const kinds = KINDS.filter(() => chance(0.38));
  if (chance(0.85) && !kinds.includes("annual")) kinds.unshift("annual");
  const maintenance_item: MaintenanceItemRow[] = kinds.map((kind, n) => {
    const [label, regulatory, months, hrs] = STD[kind];
    const done = maybe(0.8, () => past(kind === "engine_tbo" ? 4000 : 900));
    const doneHours = done && chance(0.65) ? tachOn(done) : null;
    return {
      id: kind === "custom" ? id("mx-custom", n) : `mx-${kind}`, kind,
      label: kind === "custom" ? pick(CUSTOM_LABELS) : label,
      regulatory: chance(0.92) ? regulatory : !regulatory,
      interval_months: chance(0.15) ? pick([null, 0, 1, 3, 6, 12, 24, 36]) : months,
      interval_hours: chance(0.15) ? pick([null, 10, 25, 50, 65.3, 100]) : hrs,
      last_done_date: done, last_done_hours: doneHours,
      next_due_date: chance(0.15) ? around(400) : null, next_due_hours: chance(0.12) ? r1(t0 + r() * 200 - 50) : null,
      meter: chance(0.2) ? pick<MeterName>(["tach", "hobbs", "airframe"]) : null,
      line: chance(0.15) ? pick(["airframe", "engine", "prop", "avionics"]) : null,
      provider_id: providerId(), ifr_only: kind === "vor" || kind === "pitot_static" ? chance(0.8) : chance(0.05),
      expires_on: kind === "elt_battery" ? maybe(0.85, () => around(500)) : chance(0.04) ? around(300) : null,
      ...(chance(0.15) ? { shop_kind: pick(SHOPS) } : {}),
      ...(chance(0.1) ? { visit_window_days: pick([14, 30, 90]) } : {}),
      ...(chance(0.1) ? { visit_window_hours: pick([5, 10, 50]) } : {}),
    };
  });

  const ad_compliance: AdComplianceRow[] = Array.from({ length: pick([0, 0, 1, 1, 2, 3]) }, (_, n) => {
    const recurring = chance(0.65);
    const complied = maybe(0.75, () => past(1500));
    return {
      id: id("ad", n), kind: chance(0.85) ? "ad" : "sb", reference: pick(["2011-10-09", "76-07-12", "2020-18-03", "SEL-56"]),
      recurring, status: pick(["complied", "complied", "open", "not_applicable"]),
      interval_months: recurring && chance(0.5) ? pick([6, 12, 24]) : null,
      interval_hours: recurring && chance(0.5) ? pick([50, 100, 500]) : null,
      complied_date: complied, complied_hours: complied && chance(0.6) ? tachOn(complied) : null,
      next_due_date: chance(0.3) ? around(400) : null, next_due_hours: chance(0.2) ? r1(t0 + r() * 150) : null,
      reference_entry_id: log_entry.length && chance(0.3) ? pick(log_entry).id : null,
      provider_id: providerId(),
    };
  });

  const document: DocumentRow[] = Array.from({ length: pick([0, 0, 1, 2]) }, (_, n) => ({
    id: id("doc", n), type: pick(["registration", "airworthiness_cert", "radio_license", "insurance", "weight_balance", "other", "poh_afm"]),
    title: chance(0.4) ? pick(["Hull and liability", "Insurance policy"]) : null,
    expires_on: chance(0.7) ? around(400) : null,
    renews_every_months: chance(0.3) ? pick([0, 12, 36, 84]) : null,
    track_expiry: chance(0.8), remind_lead_days: chance(0.3) ? pick([14, 30, 90]) : null,
  }));

  // Completions point at items and ADs, with or without an entry; a few name an entry that is not loaded.
  const item_completion: ItemCompletionRow[] = [];
  let c = 0;
  for (const m of maintenance_item) {
    for (let k = int(0, chance(0.4) ? 2 : 0); k > 0; k--) {
      const d = chance(0.5) && m.last_done_date ? m.last_done_date : past(900);
      const e = log_entry.length && chance(0.6) ? pick(log_entry) : null;
      item_completion.push({ id: id("c", c++), maintenance_item_id: m.id, ad_compliance_id: null,
        log_entry_id: e ? (chance(0.05) ? "e-gone" : e.id) : null, done_date: e?.entry_date && chance(0.5) ? e.entry_date : d,
        done_hours: chance(0.6) ? tachOn(d) : null });
    }
  }
  for (const a of ad_compliance) if (chance(0.3)) {
    const d = a.complied_date ?? past(900);
    const e = log_entry.length && chance(0.5) ? pick(log_entry) : null;
    item_completion.push({ id: id("c", c++), maintenance_item_id: null, ad_compliance_id: a.id, log_entry_id: e?.id ?? null, done_date: d, done_hours: chance(0.5) ? tachOn(d) : null });
  }

  const squawk = Array.from({ length: pick([0, 0, 1, 2]) }, (_, n) => ({
    id: id("sq", n), description: pick(["Nose strut flat.", "Left brake soft", "Landing light out..", "Oil leak at the sump"]),
    severity: pick([null, "low", "medium", "high"]), status: pick(["open", "open", "resolved", "in_progress"]),
  }));

  const keys = [...maintenance_item.map((m) => `mx:${m.id}`), ...ad_compliance.map((a) => `ad:${a.id}`), ...squawk.map((s) => `squawk:${s.id}`), "mx:gone"];
  const planned_visit: PlannedVisitRow[] = Array.from({ length: pick([0, 0, 0, 1, 1, 2]) }, (_, n) => {
    const week = addDays(today, int(-30, 200));
    return {
      id: id("v", n), status: pick(["planned", "planned", "in_shop", "awaiting_records", "done", "cancelled"]), week_of: week,
      visit_date: chance(0.3) ? addDays(week, int(0, 4)) : null, provider_id: providerId(),
      airport: chance(0.3) ? pick(AIRPORTS) : null, from_suggestion_key: chance(0.2) ? "0123456789abcdef" : null,
      ...(chance(0.3) ? { updated_at: `${week}T12:00:00.000Z` } : {}),
    };
  });
  const planned_visit_item: PlannedVisitItemRow[] = planned_visit.flatMap((v) => {
    const mine = keys.filter(() => chance(0.35));
    return mine.map((k) => ({ visit_id: v.id, item_key: k, done_completion_id: chance(0.15) ? "c-0" : null }));
  });

  const record_room = Array.from({ length: pick([0, 0, 0, 1, 2]) }, () => ({
    audience: pick(["buyer", "buyer", "mechanic", "insurer"]), expires_at: `${around(90)}T${pick(["00:00:00Z", "23:59:59Z"])}`,
    revoked_at: chance(0.2) ? `${past(30)}T08:00:00Z` : null,
  }));

  const input: DueInput & { _plan?: Plan } = {
    aircraft: {
      id: `ac-f${i}`, tail_number: `N${int(100, 999)}${pick(["DM", "PA", "JX", "C"])}`,
      enrollment_date: chance(0.3) ? past(2000) : null,
      enrollment_tach: chance(0.25) ? r1(t0 - r() * 500) : null,
      enrollment_hobbs: chance(0.15) ? r1(t0 + hobbsAhead - r() * 500) : null,
      enrollment_airframe: chance(0.1) ? r1(t0 + 500) : null,
      expected_hours_per_week: pick([null, null, 0, 0.5, 3, 7.5, 40]),
      situation_override: pick([null, null, null, null, "in_shop", "preparing_sale"]),
      home_base: chance(0.5) ? pick(AIRPORTS) : null,
    },
    logbook, page, hours_reading, meter_reset, log_entry, maintenance_item, ad_compliance, document,
    item_completion, service_provider, planned_visit, planned_visit_item, record_room, squawk,
    visit_suggestion_dismissal: chance(0.05) ? [{ suggestion_key: "0123456789abcdef" }] : [],
  };
  if (chance(0.15)) input._plan = { date: addDays(today, int(0, 700)), hoursPerWeek: pick([null, null, 0, 2, 8]) };
  return { name: `fuzz ${seed}#${i}`, today, input };
}

export const fuzzCases = (count = FUZZ_COUNT, seed = FUZZ_SEED) => Array.from({ length: count }, (_, i) => fuzzCase(i, seed));
