// ===========================================================================
// Hobbs ↔ Tach reconciliation (pure — no I/O; unit-tested in test/hobbs-tach).
//
// Tach is the maintenance/AD meter but is recorded rarely; hobbs shows up in
// every flight log (and MyFlightBook sync) and accrues faster. This derives the
// per-aircraft hobbs↔tach relationship from readings at the same engine-time
// point, estimates current tach from the latest hobbs when needed, and flags
// fuzzy/typo readings.
//
// KEY FACT: hobbs and tach have DIFFERENT absolute origins (either meter can be
// replaced over the aircraft's life), so only their DELTAS align. We never fit
// tach = ratio·hobbs + b globally — we work in intervals and anchor to a real
// pair. See docs/superpowers/specs/2026-07-12-hobbs-tach-reconciliation-design.md.
// ===========================================================================

// AIRFRAME is a third, independent meter: a sailplane has no engine (so no tach
// and usually no hobbs), and a motorglider's airframe time runs far ahead of its
// engine time. There is no fixed ratio between airframe and engine time, so
// airframe is RECORDED ONLY — never derived from, or bridged to, hobbs/tach.
export type Meter = "hobbs" | "tach" | "airframe";
export const METERS: Meter[] = ["hobbs", "tach", "airframe"];
/**
 * Where a reading came from. Every `hours_reading` row used to be tagged "mfb"
 * regardless of its actual `source` column, so a hand-typed reading and an
 * ADS-B estimate were indistinguishable from a MyFlightBook sync. Nothing
 * user-facing depended on it until we started showing provenance — at which
 * point the tag had to stop lying.
 */
export type ReadingSource = "entry" | "mfb" | "api" | "manual" | "adsb" | "enrollment";

/** How each source reads in the UI. Written for an owner, not a developer. */
export const READING_SOURCE_LABEL: Record<ReadingSource, string> = {
  entry: "a logbook entry",
  mfb: "MyFlightBook",
  api: "a connected app",
  manual: "entered by hand",
  adsb: "an ADS-B estimate",
  enrollment: "the starting reading",
};

/** Map the stored `hours_reading.source` string onto a ReadingSource. */
export function readingSourceOf(stored: string | null | undefined): ReadingSource {
  if (stored === "manual") return "manual";
  if (stored === "api") return "api"; // hours:write from an OAuth client (0123)
  if (String(stored ?? "").endsWith("_estimate")) return "adsb";
  // The column defaults to 'myflightbook'; anything unrecognised is likelier a
  // sync than a hand entry, and mislabelling it "entered by hand" would be the
  // more misleading of the two.
  return "mfb";
}

export type Reading = {
  id: string;
  source: ReadingSource;
  date: string | null; // ISO; null sorts oldest (e.g. enrollment)
  hobbs: number | null;
  tach: number | null;
  airframe?: number | null;
  reviewedAt: string | null; // hours_reviewed_at — suppresses anomaly re-flagging
  // True when the value was INFERRED by us (e.g. an ADS-B-derived estimate)
  // rather than read off the meter. Such a reading must never feed the
  // utilization RATE — deriving a rate from numbers we ourselves projected is
  // circular. It may still stand as a current value; that is the caller's call.
  estimated?: boolean;
};

export type RatioConfidence = "measured" | "estimated" | "default";
export type RatioResult = { ratio: number; confidence: RatioConfidence; pairs: number };
/**
 * `from` is the source of the reading this value is anchored to. When
 * `estimated` is true the number was derived (e.g. tach projected from hobbs),
 * so `from` names where the ANCHOR came from, not where the number did — the UI
 * says "estimated" separately rather than conflating the two.
 */
export type CurrentTach = { tach: number | null; estimated: boolean; asOf: string | null; rough: boolean; from: ReadingSource | null };
export type AnomalyReason = "non_monotonic" | "magnitude" | "duplicate";
export type Anomaly = {
  readingId: string;
  source: ReadingSource;
  field: Meter;
  value: number;
  suggested: number | null;
  reason: AnomalyReason;
  confidence: number; // 0–1
};

export const DEFAULT_RATIO = 0.9; // tach/hobbs when we can't measure it
const RATIO_MIN = 0.5;
const RATIO_MAX = 1.2;
const CO_WEIGHT = 1; // co-recorded pair
const INFERRED_WEIGHT = 0.5; // last-flight-hobbs → maintenance-tach
const RECENCY_HALF_LIFE = 500; // hobbs hours; recent pairs weigh more
const MIN_DELTA = 0.1; // ignore pairs too close in hobbs for a stable slope
const ANOMALY_MIN_OFF = 5; // hours; below this a deviation isn't worth flagging
const ANOMALY_CLOSER = 0.25; // a fix must be ≥4× closer to expected than the value

const round1 = (x: number) => Math.round(x * 10) / 10;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

// Chronological order; null date is oldest, ties broken by hobbs then tach.
const chrono = (a: Reading, b: Reading) =>
  (a.date ?? "").localeCompare(b.date ?? "") ||
  (a.hobbs ?? Infinity) - (b.hobbs ?? Infinity) ||
  (a.tach ?? Infinity) - (b.tach ?? Infinity);

// ---------------------------------------------------------------------------
// Meter resets — a hobbs or tach that was REPLACED and restarted near zero.
//
// Every consumer below (ratio, currents, baselines, anomalies) assumes a meter
// only ever counts up. A replacement violates that, and the damage is silent:
// the last-done baseline for a pre-replacement annual sits on the old scale
// while "current" sits on the new one, so the countdown is nonsense and the
// boundary reading gets flagged as a typo forever.
//
// Fix: shift every reading onto one continuous TOTAL-TIME scale (old readings
// keep their value; post-reset readings gain the span of the retired meter), and
// do it once at the edge — in aircraftHours — so nothing downstream has to know.
// ---------------------------------------------------------------------------

export type MeterReset = {
  meter: Meter;
  date: string; // first date on the NEW meter
  prior: number | null; // last reading on the OLD meter (null → inferred)
  next: number; // what the new meter started at
};

/**
 * Fill in `prior` where the owner didn't record it, from the highest reading
 * this meter reached in the era that reset ended. Each reset's era starts at the
 * previous reset for the same meter, so this stays correct across two swaps.
 */
function resolvePriors(readings: Reading[], resets: MeterReset[]): MeterReset[] {
  const byMeter = new Map<Meter, MeterReset[]>();
  for (const r of resets) byMeter.set(r.meter, [...(byMeter.get(r.meter) ?? []), r]);
  const out: MeterReset[] = [];
  for (const [meter, list] of byMeter) {
    const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
    sorted.forEach((reset, i) => {
      if (reset.prior != null) return out.push(reset);
      const eraStart = i > 0 ? sorted[i - 1].date : null;
      const inEra = readings
        .filter((r) => r[meter] != null && (r.date ?? "") < reset.date)
        .filter((r) => eraStart == null || (r.date ?? "") >= eraStart)
        .map((r) => r[meter] as number);
      // No reading in the retired era → nothing to carry forward; 0 keeps the
      // new meter's own values intact rather than inventing history.
      out.push({ ...reset, prior: inEra.length ? Math.max(...inEra) : 0 });
    });
  }
  return out;
}

/**
 * Hours to ADD to a `meter` reading dated `date` to put it on the total scale.
 * Each retired meter contributes the span it covered (prior − next); a reading
 * is offset by every reset at or before its date. Undated readings (an
 * enrollment with no date) are treated as oldest, i.e. offset 0.
 */
export function resetOffset(resets: MeterReset[], meter: Meter, date: string | null): number {
  return resets
    .filter((r) => r.meter === meter && (date ?? "") >= r.date)
    .reduce((sum, r) => sum + ((r.prior ?? 0) - r.next), 0);
}

/** Every reading on one continuous total-time scale. No resets → unchanged. */
export function applyResets(readings: Reading[], resets: MeterReset[]): Reading[] {
  if (!resets.length) return readings;
  const resolved = resolvePriors(readings, resets);
  return readings.map((r) => {
    const out = { ...r };
    for (const m of METERS) {
      const v = r[m];
      if (v != null) out[m] = round1(v + resetOffset(resolved, m, r.date));
    }
    return out;
  });
}

/**
 * A stored meter scalar (maintenance_item.last_done_hours, an AD's next_due) on
 * the total scale. Those were typed against whatever the meter read at the time,
 * so they need the same shift as a reading of the same date before being
 * compared with one.
 */
export function toTotal(
  value: number | null,
  date: string | null,
  meter: Meter,
  resets: MeterReset[],
): number | null {
  if (value == null) return null;
  if (!resets.length) return value;
  return round1(value + resetOffset(resets, meter, date));
}

/** Total-scale value back to what the physical meter reads today. */
export function toFace(
  value: number | null,
  date: string | null,
  meter: Meter,
  resets: MeterReset[],
): number | null {
  if (value == null) return null;
  if (!resets.length) return value;
  return round1(value - resetOffset(resets, meter, date));
}

/**
 * Drop the hobbs on any reading where hobbs === tach. Real hobbs and tach are
 * different meters and effectively never read exactly equal, so an equal pair is
 * a duplicated-value extraction artifact (the tach value keyed into both fields,
 * e.g. an engine-log entry). Treating it as hobbs would fabricate a ratio-1.0
 * co-recorded pair and could masquerade as "current hobbs". Keep the tach.
 */
export function normalizeReadings(readings: Reading[]): Reading[] {
  return readings.map((r) =>
    r.hobbs != null && r.tach != null && r.hobbs === r.tach ? { ...r, hobbs: null } : r,
  );
}

/**
 * Readings whose hobbs === tach — the tach value keyed into both fields. Flagged
 * so the owner can clear the bogus hobbs at the source (the forecast already
 * ignores it via normalizeReadings). The fix is to CLEAR hobbs, so `suggested`
 * is null. Run on RAW readings, before normalization. Skips reviewed readings.
 */
export function detectDuplicateMeters(readings: Reading[]): Anomaly[] {
  return readings
    .filter((r) => r.reviewedAt == null && r.hobbs != null && r.tach != null && r.hobbs === r.tach)
    .map((r) => ({
      readingId: r.id,
      source: r.source,
      field: "hobbs" as Meter,
      value: r.hobbs as number,
      suggested: null,
      reason: "duplicate" as AnomalyReason,
      confidence: 0.9,
    }));
}

export type Pair = {
  hobbs: number;
  tach: number;
  date: string | null;
  weight: number;
  /** Source of the reading this pair came from — surfaced as provenance. */
  source: ReadingSource;
};

/** Pairs of (hobbs, tach) at the same engine-time point. */
export function buildPairs(readings: Reading[]): Pair[] {
  const sorted = [...readings].sort(chrono);
  const pairs: Pair[] = [];
  let maxHobbsSoFar: number | null = null; // = the last flight's ending hobbs
  for (const r of sorted) {
    if (r.hobbs != null && r.tach != null) {
      pairs.push({ hobbs: r.hobbs, tach: r.tach, date: r.date, weight: CO_WEIGHT, source: r.source });
    } else if (r.tach != null && maxHobbsSoFar != null) {
      // tach-only (maintenance): nothing ran the engine since the last flight,
      // so its hobbs = the highest hobbs recorded before it.
      pairs.push({ hobbs: maxHobbsSoFar, tach: r.tach, date: r.date, weight: INFERRED_WEIGHT, source: r.source });
    }
    if (r.hobbs != null) maxHobbsSoFar = Math.max(maxHobbsSoFar ?? -Infinity, r.hobbs);
  }
  return pairs;
}

/** Weighted median of {value, w}. */
export function weightedMedian(items: { value: number; w: number }[]): number {
  const sorted = [...items].sort((a, b) => a.value - b.value);
  const half = sorted.reduce((s, i) => s + i.w, 0) / 2;
  let acc = 0;
  for (const it of sorted) {
    acc += it.w;
    if (acc >= half) return it.value;
  }
  return sorted[sorted.length - 1].value;
}

/** Per-aircraft tach/hobbs rate, from co-recorded (dominant) + inferred pairs. */
export function deriveRatio(readings: Reading[]): RatioResult {
  const pairs = buildPairs(readings);
  if (pairs.length < 2) return { ratio: DEFAULT_RATIO, confidence: "default", pairs: pairs.length };

  const byHobbs = [...pairs].sort((a, b) => a.hobbs - b.hobbs);
  const latestHobbs = Math.max(...pairs.map((p) => p.hobbs));
  const slopes: { value: number; w: number }[] = [];
  for (let i = 1; i < byHobbs.length; i++) {
    const a = byHobbs[i - 1];
    const b = byHobbs[i];
    const dh = b.hobbs - a.hobbs;
    if (dh < MIN_DELTA) continue;
    const recency = 0.5 ** ((latestHobbs - b.hobbs) / RECENCY_HALF_LIFE);
    slopes.push({ value: (b.tach - a.tach) / dh, w: Math.min(a.weight, b.weight) * recency });
  }
  if (slopes.length === 0) return { ratio: DEFAULT_RATIO, confidence: "default", pairs: pairs.length };

  const ratio = clamp(weightedMedian(slopes), RATIO_MIN, RATIO_MAX);
  const coRecorded = pairs.filter((p) => p.weight === CO_WEIGHT).length;
  return { ratio, confidence: coRecorded >= 2 ? "measured" : "estimated", pairs: pairs.length };
}

// The CURRENT value of a meter = the most recent reading by DATE, not the max.
// A meter can be replaced/reset (so an old reading may read higher than now), and
// a stray/mis-keyed value (a tach number in a hobbs field, or a total-time
// enrollment) must not become "current" — the max would grab it forever.
//
// On a same-date tie we pick the value CLOSEST to the prior (earlier-date)
// reading, NOT the max — otherwise a stray reading sharing the latest date (e.g. a
// bad MFB hobbs of 6267.9 landing next to the real 957.6) hijacks "current" purely
// by being largest. Ties among equally-close → the higher (a flight's ending
// reading over a mid-day note); no earlier reading to anchor against → the higher.
/**
 * Drop ADS-B estimates that a real reading has already overtaken.
 *
 * An estimate is a FALLBACK OBSERVER, never a correction: it exists to say "the
 * aircraft demonstrably flew and nothing in your records accounts for it". The
 * moment a real reading reaches or passes it, it has nothing left to add —
 * meters are cumulative, so a measured 965.1 already contains whatever the
 * estimate was guessing at.
 *
 * Without this, an estimate competes with real readings on equal terms and the
 * anchor-proximity tie-break below actively PREFERS it: ADS-B airborne time
 * excludes taxi and runup, so an estimate is systematically *closer* to the
 * previous reading than the true value is. Observed on N9363V — an accepted
 * estimate of 964.4 beat a MyFlightBook sync of 965.1 covering the same flights,
 * and kept beating it on every later render.
 *
 * An estimate ABOVE every real reading survives: that's the case it was built
 * for, flying your records don't cover yet.
 */
function dropSupersededEstimates<K extends Meter>(
  rows: (Reading & Record<K, number>)[],
  k: K,
): (Reading & Record<K, number>)[] {
  const real = rows.filter((r) => !r.estimated);
  if (real.length === 0) return rows; // nothing measured to supersede them
  const highestReal = real.reduce((m, r) => (r[k] > m ? r[k] : m), -Infinity);
  return rows.filter((r) => !r.estimated || r[k] > highestReal);
}

function currentReading<K extends Meter>(
  input: (Reading & Record<K, number>)[],
  k: K,
): (Reading & Record<K, number>) | null {
  const rows = dropSupersededEstimates(input, k);
  if (!rows.length) return null;
  const latestDate = rows.reduce((d, r) => ((r.date ?? "") > d ? r.date ?? "" : d), "");
  const onLatest = rows.filter((r) => (r.date ?? "") === latestDate);
  if (onLatest.length === 1) return onLatest[0];
  // Several flights on one date have no time-of-day in MFB. When their values
  // fit within one day's possible flying, the highest is the ending reading.
  // Keep the anchor-based outlier guard below for wildly inconsistent rows.
  const low = Math.min(...onLatest.map((r) => r[k]));
  const high = Math.max(...onLatest.map((r) => r[k]));
  if (high - low <= 24) return onLatest.reduce((b, r) => (r[k] > b[k] ? r : b));
  const earlier = rows.filter((r) => (r.date ?? "") < latestDate);
  if (!earlier.length) return onLatest.reduce((b, r) => (r[k] > b[k] ? r : b));
  const anchor = earlier.reduce((b, r) => ((r.date ?? "") > (b.date ?? "") ? r : b));
  return onLatest.reduce((best, r) => {
    const dr = Math.abs(r[k] - anchor[k]);
    const db = Math.abs(best[k] - anchor[k]);
    return dr < db || (dr === db && r[k] > best[k]) ? r : best;
  });
}

// The most recent (hobbs, tach) pair — the anchor forecasts walk forward from.
const latestPair = (pairs: Pair[]): Pair =>
  [...pairs].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "") || a.hobbs - b.hobbs)[pairs.length - 1];

/** Current tach — actual when a recent tach anchors it, else estimated from hobbs. */
export function currentTach(readings: Reading[]): CurrentTach {
  const pairs = buildPairs(readings);
  const latestHobbs = currentReading(readings.filter((r) => r.hobbs != null) as (Reading & { hobbs: number })[], "hobbs");
  const latestTach = currentReading(readings.filter((r) => r.tach != null) as (Reading & { tach: number })[], "tach");

  if (pairs.length === 0) {
    // Can't relate the meters (no shared point). Prefer an actual tach reading —
    // it's the authoritative maintenance meter (covers the all-tach logbook).
    // shortcut: a tach-then-only-hobbs history falls back to the (stale) tach here too. Bridge with the default
    // ratio when an owner reports a current tach that ignores newer hobbs-only entries.
    if (latestTach) return { tach: round1(latestTach.tach), estimated: false, asOf: latestTach.date, rough: false, from: latestTach.source };
    return latestHobbs
      ? { tach: round1(latestHobbs.hobbs * DEFAULT_RATIO), estimated: true, asOf: latestHobbs.date, rough: true, from: latestHobbs.source }
      : { tach: null, estimated: false, asOf: null, rough: false, from: null };
  }

  const { ratio, confidence } = deriveRatio(readings);
  const anchor = latestPair(pairs);

  if (latestHobbs && latestHobbs.hobbs > anchor.hobbs) {
    return {
      tach: round1(anchor.tach + ratio * (latestHobbs.hobbs - anchor.hobbs)),
      estimated: true,
      asOf: latestHobbs.date,
      rough: confidence === "default",
      from: latestHobbs.source,
    };
  }
  return { tach: round1(anchor.tach), estimated: false, asOf: anchor.date, rough: false, from: anchor.source };
}

export type CurrentHobbs = { hobbs: number | null; estimated: boolean; asOf: string | null; rough: boolean; from: ReadingSource | null };

/**
 * Current hobbs — the meter usage items (oil, etc.) count down on. Hobbs is the
 * abundant, frequently-recorded meter, so the latest hobbs reading is normally
 * the actual value; only an all-tach logbook needs it bridged from tach via the
 * ratio (flagged estimated).
 */
export function currentHobbs(readings: Reading[]): CurrentHobbs {
  const latestHobbs = currentReading(readings.filter((r) => r.hobbs != null) as (Reading & { hobbs: number })[], "hobbs");
  if (latestHobbs) return { hobbs: round1(latestHobbs.hobbs), estimated: false, asOf: latestHobbs.date, rough: false, from: latestHobbs.source };

  // No hobbs ever recorded — bridge from the current tach.
  const ct = currentTach(readings);
  if (ct.tach == null) return { hobbs: null, estimated: false, asOf: null, rough: false, from: null };
  const pairs = buildPairs(readings);
  if (pairs.length === 0)
    return { hobbs: round1(ct.tach / DEFAULT_RATIO), estimated: true, asOf: ct.asOf, rough: true, from: ct.from };
  const { ratio } = deriveRatio(readings);
  const anchor = latestPair(pairs);
  return { hobbs: round1(anchor.hobbs + (ct.tach - anchor.tach) / ratio), estimated: true, asOf: ct.asOf, rough: ct.rough, from: ct.from };
}

export type CurrentAirframe = { airframe: number | null; estimated: boolean; asOf: string | null; rough: boolean; from: ReadingSource | null };

/**
 * How far a co-recorded airframe and tach may sit apart and still count as the
 * same number. Transcription slop and rounding, not drift — a real divergence
 * (a tach fitted after the airframe had hours on it) is orders of magnitude
 * bigger than this.
 */
const AIRFRAME_TACH_TOLERANCE = 1.0;

/**
 * Does this aircraft's airframe total track its tach?
 *
 * True when no reading that recorded BOTH disagrees by more than the tolerance.
 * Most logbooks write total time straight off the tach, so wherever the two
 * appear together they agree, and a tach reading can be read as a total.
 *
 * False as soon as one co-recorded pair diverges. That aircraft keeps the two
 * numbers apart on purpose — a tach fitted after the airframe already had hours,
 * or an airframe accruing time the tach never sees — and synthesising there
 * would invent hours.
 *
 * No co-recorded pair is not evidence of divergence, so it stays true; with no
 * tach there is nothing to synthesise from and the caller still gets null.
 */
export function airframeTracksTach(readings: Reading[]): boolean {
  return !readings.some(
    (r) =>
      r.airframe != null &&
      r.tach != null &&
      Math.abs(r.airframe - r.tach) > AIRFRAME_TACH_TOLERANCE,
  );
}

/**
 * Readings with airframe filled in from tach, where the logbook keeps its total
 * time on the tach.
 *
 * This is what makes airframe-hours countdowns work on an ordinary book. Such a
 * book records "TT" only now and then and a tach reading every time, so the
 * airframe series is too sparse to anchor a countdown — the current value and
 * the last-done baseline both land on whatever airframe entry happened to exist,
 * possibly years away. Filling from the tach gives it the same dense series the
 * other meters have.
 *
 * A recorded airframe value is never overwritten, and nothing is filled at all
 * once a co-recorded pair has diverged.
 */
export function withAirframeFromTach(readings: Reading[]): Reading[] {
  if (!airframeTracksTach(readings)) return readings;
  return readings.map((r) =>
    r.airframe == null && r.tach != null ? { ...r, airframe: r.tach } : r,
  );
}

/**
 * Current AIRFRAME time — the latest reading, with the tach standing in for a
 * total the logbook never wrote down.
 *
 * Airframe time has no FIXED relationship to the other meters (a glider accrues
 * airframe hours with the engine off), so this never bridges by ratio the way
 * hobbs↔tach does. It reads the tach directly, and only where the logbook itself
 * shows the two have never diverged.
 *
 * A stood-in value is marked `estimated`: the hours are real, but nobody wrote
 * them in the airframe column, so every consumer that already distinguishes a
 * recorded reading from a derived one keeps doing so.
 */
export function currentAirframe(readings: Reading[]): CurrentAirframe {
  const recorded = new Set(readings.filter((r) => r.airframe != null).map((r) => r.id));
  const filled = withAirframeFromTach(readings);
  const latest = currentReading(
    filled.filter((r) => r.airframe != null) as (Reading & { airframe: number })[],
    "airframe",
  );
  if (!latest) return { airframe: null, estimated: false, asOf: null, rough: false, from: null };
  return {
    airframe: round1(latest.airframe),
    estimated: !recorded.has(latest.id),
    asOf: latest.date,
    rough: false,
    from: latest.source,
  };
}

export function meterValueAtDate(rawReadings: Reading[], date: string | null, meter: Meter): number | null {
  if (!date) return null;
  // An ordinary logbook writes "TT" only occasionally, so the airframe series is
  // too sparse to anchor a countdown against; fill it from the tach first.
  const readings = meter === "airframe" ? withAirframeFromTach(rawReadings) : rawReadings;
  const withVal = readings.filter((r) => r[meter] != null) as (Reading & Record<Meter, number>)[];
  if (withVal.length) {
    const onOrBefore = withVal.filter((r) => (r.date ?? "") <= date);
    const pick = onOrBefore.length
      ? onOrBefore.reduce((b, r) => ((r.date ?? "") > (b.date ?? "") ? r : b))
      : withVal.reduce((b, r) => ((r.date ?? "9999") < (b.date ?? "9999") ? r : b));
    return round1(pick[meter]);
  }
  // No reading in this meter at all — bridge from the other meter at that date.
  // Airframe has no RATIO to bridge across, so it never scales from hobbs; but
  // where the logbook keeps its total on the tach it can take the tach reading
  // directly, which is what makes an airframe-hours countdown possible at all on
  // a book that never wrote a separate total. Same condition as currentAirframe.
  // Airframe never SCALES from another meter — there is no ratio to scale
  // across. It is only ever read directly off the tach, which the filled series
  // above has already done wherever it applies.
  if (meter === "airframe") return null;
  const other: Meter = meter === "hobbs" ? "tach" : "hobbs";
  if (!readings.some((r) => r[other] != null)) return null;
  const otherVal = meterValueAtDate(readings, date, other);
  if (otherVal == null) return null;
  const pairs = buildPairs(readings);
  if (pairs.length === 0) return null;
  const { ratio } = deriveRatio(readings);
  const anchor = latestPair(pairs);
  // Δ on this meter ≈ ratio·Δhobbs; invert when converting tach→hobbs.
  return meter === "tach"
    ? round1(anchor.tach + ratio * (otherVal - anchor.hobbs))
    : round1(anchor.hobbs + (otherVal - anchor.tach) / ratio);
}

/**
 * Everything needed to convert a HOBBS reading into the equivalent TACH.
 *
 * Serializable on purpose: the server derives it and hands it to a client
 * component, which can't receive a function.
 */
export type TachBridge = {
  /** dTach/dHobbs for this aircraft. */
  ratio: number;
  /** A real co-recorded pair the conversion is anchored on. */
  anchorHobbs: number;
  anchorTach: number;
  confidence: RatioConfidence;
};

/**
 * Build a hobbs→tach converter for this aircraft, or null if nothing anchors it.
 *
 * The ratio ALONE is not enough and assuming otherwise is the trap here: hobbs
 * and tach are independent cumulative counters with unrelated origins (946.1
 * hobbs sitting beside 4141.6 tach on the same aeroplane). `ratio` is the SLOPE,
 * so a conversion has to start from a real co-recorded pair and walk the
 * difference: tach ≈ anchorTach + ratio·(hobbs − anchorHobbs). Multiplying
 * hobbs by the ratio would be off by thousands of hours.
 */
export function tachBridge(readings: Reading[]): TachBridge | null {
  const pairs = buildPairs(readings);
  if (pairs.length === 0) return null;
  const { ratio, confidence } = deriveRatio(readings);
  const anchor = latestPair(pairs);
  return { ratio, anchorHobbs: anchor.hobbs, anchorTach: anchor.tach, confidence };
}

/** Apply a bridge: the tach this aircraft would have read at `hobbs`. */
export function tachFromHobbs(bridge: TachBridge, hobbs: number): number {
  return round1(bridge.anchorTach + bridge.ratio * (hobbs - bridge.anchorHobbs));
}

/** Plausible typo-corrections of a reading: digit insert/delete/transpose + decimal shift. */
export function digitEditCandidates(value: number): number[] {
  const out = new Set<number>();
  const add = (n: number) => {
    if (Number.isFinite(n) && n > 0) out.add(round1(n));
  };
  const intPart = Math.trunc(value);
  const frac = value - intPart;
  const ds = String(intPart);
  for (let i = 0; i < ds.length; i++) {
    const s = ds.slice(0, i) + ds.slice(i + 1); // delete one digit
    if (s) add(parseInt(s, 10) + frac);
  }
  for (let i = 0; i <= ds.length; i++)
    for (let d = 0; d <= 9; d++) add(parseInt(ds.slice(0, i) + d + ds.slice(i), 10) + frac); // insert
  for (let i = 0; i < ds.length - 1; i++) {
    const a = ds.split(""); // transpose adjacent
    [a[i], a[i + 1]] = [a[i + 1], a[i]];
    add(parseInt(a.join(""), 10) + frac);
  }
  add(value * 10);
  add(value / 10);
  add(value * 100);
  add(value / 100);
  out.delete(round1(value));
  return [...out];
}

/** Flag hobbs/tach values that read like typos, with a suggested correction. */
export function detectAnomalies(readings: Reading[]): Anomaly[] {
  const anomalies: Anomaly[] = [];
  for (const field of METERS) {
    const series = readings
      .filter((r) => r[field] != null)
      .sort(chrono)
      .map((r) => ({ id: r.id, source: r.source, value: r[field] as number, reviewedAt: r.reviewedAt }));

    for (let i = 0; i < series.length; i++) {
      const cur = series[i];
      if (cur.reviewedAt != null) continue;
      const prev = i > 0 ? series[i - 1].value : null;
      const next = i < series.length - 1 ? series[i + 1].value : null;
      const value = cur.value;
      const expected = prev != null && next != null ? (prev + next) / 2 : prev ?? next;
      if (expected == null) continue; // a single reading — nothing to compare against

      const best = digitEditCandidates(value)
        .filter((c) => (prev == null || c >= prev) && (next == null || c <= next))
        .reduce<number | null>(
          (b, c) => (b == null || Math.abs(c - expected) < Math.abs(b - expected) ? c : b),
          null,
        );

      const belowPrev = prev != null && value < prev;
      const aboveNext = next != null && value > next;
      // A value far from expected that a single digit-edit would land right by it.
      const farOff =
        best != null &&
        Math.abs(value - expected) > ANOMALY_MIN_OFF &&
        Math.abs(best - expected) < ANOMALY_CLOSER * Math.abs(value - expected);
      // A gross magnitude spike no digit-edit explains and that monotonicity can't
      // catch — notably the MOST-RECENT reading (next==null, so aboveNext never
      // fires). This is what let a bad MFB hobbs of 6267.9 sit unflagged next to the
      // real 957.6. Conservative gate (>2× and >500 hrs over) to avoid nagging on a
      // legitimately large gap between sparse readings.
      const grossSpike = expected != null && value > 2 * expected && value - expected > 500;

      if (!belowPrev && !aboveNext && !farOff && !grossSpike) continue;
      anomalies.push({
        readingId: cur.id,
        source: cur.source,
        field,
        value,
        suggested: best != null ? round1(best) : null,
        reason: belowPrev ? "non_monotonic" : "magnitude",
        confidence: best != null ? 0.8 : 0.5,
      });
    }
  }
  return anomalies;
}
