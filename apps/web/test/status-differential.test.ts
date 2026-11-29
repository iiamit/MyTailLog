// v1 / v2 differential (TST-07, DAT-01 M3). Runs every due fixture input (the curated files and the 2,000-case fuzz
// file in packages/shared/fixtures) three ways and compares item by item:
//   1. the v1 adapter (lib/due/v1.ts), which the v1 screens, the dashboard and /api/v1 airworthiness now read:
//      must agree with computeStatus everywhere (zero divergence, the DAT-01 acceptance check);
//   2. the legacy lib/status.ts buildStatusItems, kept only for the Capacitor app: every disagreement with the engine
//      is reported (test diagnostics) and counted by reason, so a change on either side shows up here.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { computeStatus, type DueInput, type StatusBody } from "../src/lib/due/engine";
import { AD_NOT_APPLYING, apiDueBody, v1StatusItems, v1Summary, v1SummaryOf, URGENCY_OF } from "../src/lib/due/v1";
import { buildStatusItems, type AdLite, type MeterCurrents } from "../src/lib/status";
import { toReadings, currentMetersFrom } from "../src/lib/aircraftHours";
import { maintenanceNextDue } from "../src/lib/maintenance";
import { computeNextDue } from "../src/lib/compliance";

type AdStatus = Parameters<typeof computeNextDue>[0]["status"];
import type { MaintenanceItem } from "../src/lib/database.types";

const DIR = new URL("../../../packages/shared/fixtures/", import.meta.url);
type Case = { name: string; today: string; input: DueInput & { _plan?: unknown } };
const STATUS_FILES = ["due-calendar", "due-hours", "status-thresholds", "projection", "verdict", "visits", "plan-date", "visit-risk", "snapshot-N734DM-2026-11-18"];
const curated: Case[] = STATUS_FILES.flatMap((f) =>
  (JSON.parse(readFileSync(new URL(`${f}.json`, DIR), "utf8")).cases as Case[]).map((c) => ({ ...c, name: `${f}: ${c.name}` })));
const fuzz: Case[] = JSON.parse(gunzipSync(readFileSync(new URL("due-fuzz.json.gz", DIR))).toString("utf8")).cases;
const all = [...curated, ...fuzz];
const round1 = (x: number) => Math.round(x * 10) / 10;

test("differential: the v1 adapter agrees with computeStatus on every fixture input (zero divergence)", (t) => {
  const diverged: string[] = [];
  const add = (msg: string) => diverged.push(msg);
  let compared = 0;
  let hoursChecked = 0;
  let resetHoursChecked = 0;
  let openOnceListed = 0;
  let notApplyingSeen = 0;
  for (const c of all) {
    const snap = computeStatus(c.input, c.today);
    const byKey = new Map(snap.items.map((i) => [i.key, i]));
    const ads = c.input.ad_compliance ?? [];
    const items = v1StatusItems(snap, c.input);

    // Scope, from the rows rather than the snapshot: every maintenance item, and the ADs that apply and are due items
    // (09 §3.2: recurring or open; Does not apply / Superseded left out as v1 always did).
    const wantMx = (c.input.maintenance_item ?? []).map((m) => m.id).sort();
    const wantAd = ads.filter((a) => (a.recurring || a.status === "open") && !AD_NOT_APPLYING.has(a.status)).map((a) => a.id).sort();
    const gotMx = items.filter((i) => i.source === "maintenance").map((i) => i.id).sort();
    const gotAd = items.filter((i) => i.source === "ad").map((i) => i.id).sort();
    if (JSON.stringify(gotMx) !== JSON.stringify(wantMx)) add(`${c.name}: v1 lists maintenance ${gotMx} want ${wantMx}`);
    if (JSON.stringify(gotAd) !== JSON.stringify(wantAd)) add(`${c.name}: v1 lists ADs ${gotAd} want ${wantAd}`);
    // Before M3 the v1 lists held recurring ADs only; an open one-time AD is new on them (09 §3.2, the spec wins).
    openOnceListed += ads.filter((a) => !a.recurring && a.status === "open").length;

    for (const v of items) {
      const e = byKey.get(`${v.source === "ad" ? "ad" : "mx"}:${v.id}`)!;
      compared++;
      const want = { urgency: URGENCY_OF[e.status], nextDueDate: e.calendar?.dueDate ?? null, nextDueHours: e.hours?.dueAt ?? null, lastDoneDate: e.lastDone?.date ?? null };
      const got = { urgency: v.urgency, nextDueDate: v.nextDueDate, nextDueHours: v.nextDueHours, lastDoneDate: v.lastDoneDate };
      if (JSON.stringify(want) !== JSON.stringify(got)) add(`${c.name} ${e.key}: v1 ${JSON.stringify(got)} engine ${JSON.stringify(want)}`);
      // The screens count on one scale: current and limit both stitched, so their gap is the engine's hours left.
      if (e.hours && v.currentForItem != null && v.nextDueForItem != null && round1(v.nextDueForItem - v.currentForItem) !== e.hours.remaining)
        add(`${c.name} ${e.key}: v1 screen gap ${round1(v.nextDueForItem - v.currentForItem)} vs ${e.hours.remaining} h left`);
    }

    // The public API.
    const api = apiDueBody(snap, c.input);
    if (api.airworthiness_directives.length !== ads.length) add(`${c.name}: API lists ${api.airworthiness_directives.length} of ${ads.length} ADs`);
    ads.forEach((a, n) => {
      const d = api.airworthiness_directives[n];
      if (AD_NOT_APPLYING.has(a.status)) {
        notApplyingSeen++;
        if (d.urgency !== "none") add(`${c.name} ad:${a.id}: ${a.status} AD reads ${d.urgency}`);
      } else if (!(a.recurring || a.status === "open") && d.urgency !== "none") add(`${c.name} ad:${a.id}: untracked AD reads ${d.urgency}`);
    });
    // Hours on the meter's face: next_due_hours minus what the meter reads is the engine's hours left (09 §3.1).
    const rows: { key: string; next_due_hours: number | null; urgency: string }[] = [
      ...api.inspections.map((x, n) => ({ ...x, key: `mx:${(c.input.maintenance_item ?? [])[n].id}` })),
      ...api.airworthiness_directives.map((x, n) => ({ ...x, key: `ad:${ads[n].id}` })),
    ];
    for (const r of rows) {
      const e = byKey.get(r.key);
      if (!e?.hours || r.urgency === "none" && r.key.startsWith("ad:") && !wantAd.includes(r.key.slice(3))) continue;
      const face = snap.meters[e.hours.meter].face;
      if (face == null || r.next_due_hours == null) continue;
      hoursChecked++;
      if ((c.input.meter_reset ?? []).length) resetHoursChecked++;
      if (round1(r.next_due_hours - face) !== e.hours.remaining) add(`${c.name} ${r.key}: API next_due_hours ${r.next_due_hours} - face ${face} != ${e.hours.remaining} h left`);
    }
    const tracked = rows.filter((r) => r.key.startsWith("mx:") || wantAd.includes(r.key.slice(3)));
    const overdue = tracked.filter((x) => x.urgency === "overdue").length;
    if (api.summary.overdue !== overdue || api.summary.nothing_overdue !== (overdue === 0) || api.summary.airworthy !== api.summary.nothing_overdue)
      add(`${c.name}: summary ${JSON.stringify(api.summary)} vs ${overdue} overdue`);
    if (JSON.stringify(v1SummaryOf(snap, c.input)) !== JSON.stringify(v1Summary(items))) add(`${c.name}: v1SummaryOf differs from the listed items`);
    if (api.as_of !== c.today) add(`${c.name}: as_of ${api.as_of}`);
  }
  t.diagnostic(`${compared} v1 items, ${hoursChecked} API hours limits (${resetHoursChecked} after a meter swap), ${notApplyingSeen} Does not apply / Superseded ADs, ${openOnceListed} open one-time ADs now on the v1 lists`);
  assert.ok(compared > 5000, `${compared} items compared`);
  assert.ok(resetHoursChecked > 50, `${resetHoursChecked} hours limits after a meter swap checked`);
  assert.ok(notApplyingSeen > 100, `${notApplyingSeen} not-applying ADs checked`);
  assert.deepEqual(diverged.slice(0, 20), [], `${diverged.length} v1 adapter divergences`);
});

test("differential: no v1 screen or API computes status with lib/status.ts any more", () => {
  const offenders: string[] = [];
  const walk = (dir: URL) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const u = new URL(e.name + (e.isDirectory() ? "/" : ""), dir);
      if (e.isDirectory()) walk(u);
      else if (/\.tsx?$/.test(e.name) && !u.pathname.endsWith("/lib/status.ts") && /\bbuildStatusItems\b/.test(readFileSync(u, "utf8"))) offenders.push(u.pathname);
    }
  };
  walk(new URL("../src/", import.meta.url));
  assert.deepEqual(offenders, [], "the v1 screens read computeStatus through lib/due/v1.ts (M3)");
});

/** Why legacy status.ts and the engine disagree on one item, by the 09 §3 rule involved. */
function reason(c: Case, snap: StatusBody, key: string, legacy: string): string {
  const e = snap.items.find((i) => i.key === key)!;
  const mx = (c.input.maintenance_item ?? []).find((m) => `mx:${m.id}` === key);
  const done = (c.input.item_completion ?? []).filter((x) => `mx:${x.maintenance_item_id}` === key || `ad:${x.ad_compliance_id}` === key);
  if (key.startsWith("ad:")) return "AD: v1 judges the stored next due, the engine works it out from the compliance (09 §3.2)";
  if (done.length || e.waitingEntryId) return "last done: v1 reads the item's columns, the engine the confirmed completions (09 §3.1)";
  if (e.status === "no_record" || legacy === "none") return "no record: v1 and the engine disagree on whether there is enough to judge (09 §3.2)";
  if (mx?.kind === "vor" || mx?.kind === "elt_battery" || mx?.expires_on) return "expiry / VOR: due-soon window or expiry date (09 §3.2)";
  if (e.hours) return "hours: meter choice, stitched scale or unconfirmed readings (09 §3.1, §3.2)";
  return "calendar: due-soon window or calendar rule (09 §3.2)";
}

/** Why the engine tracks an item legacy status.ts does not list (Capacitor's lists: maintenance items, applying recurring ADs). */
function engineOnlyReason(c: Case, key: string): string {
  const ad = (c.input.ad_compliance ?? []).find((a) => `ad:${a.id}` === key);
  if (ad && AD_NOT_APPLYING.has(ad.status)) return `engine tracks a recurring AD marked ${ad.status} (09 §3.2 has no status test; v1 and the API leave it out)`;
  if (ad && !ad.recurring) return "engine tracks an open one-time AD; status.ts lists recurring ADs only (09 §3.2)";
  return "engine tracks an item status.ts does not list (09 §3.2)";
}

/** Capacitor's meter currents as it builds them: the reading reconciler (lib/aircraftHours.ts) over the same rows. */
function reconciledCurrents(c: Case): MeterCurrents {
  const a = c.input.aircraft;
  const raw = toReadings(
    (c.input.log_entry ?? []).map((e) => ({ hours_reviewed_at: null, authored_superseded_by: null, ...e })) as unknown as Parameters<typeof toReadings>[0],
    (c.input.hours_reading ?? []).map((r) => ({ hours_reviewed_at: null, ...r })) as unknown as Parameters<typeof toReadings>[1],
    { hobbs: a.enrollment_hobbs ?? null, tach: a.enrollment_tach ?? null, airframe: a.enrollment_airframe ?? null, date: a.enrollment_date ?? null },
  );
  // status.ts takes resets with a known prior value (the engine also infers a missing one from the readings).
  const resets = (c.input.meter_reset ?? []).filter((r) => r.prior_value != null)
    .map((r) => ({ meter: r.meter, date: r.reset_date, prior: r.prior_value as number, next: r.new_value }));
  const m = currentMetersFrom(raw, resets);
  return {
    tach: m.tach.tach, hobbs: m.hobbs.hobbs, airframe: m.airframe.airframe,
    tachEstimated: m.tach.estimated, hobbsEstimated: m.hobbs.estimated, airframeEstimated: m.airframe.estimated,
    baselineFor: m.baselineFor, toTotalHours: m.toTotalHours,
  };
}

/** Run legacy buildStatusItems on one case the way the Capacitor app feeds it. */
function runLegacy(c: Case, currents: MeterCurrents) {
  // The item rows as stored (the v1 write path stores next due from the last done) and the recurring ADs that apply
  // (next due stored from the compliance).
  const ads = (c.input.ad_compliance ?? []).filter((a) => a.recurring && !AD_NOT_APPLYING.has(a.status));
  mock.timers.enable({ apis: ["Date"], now: Date.parse(`${c.today}T12:00:00Z`) });
  try {
    return buildStatusItems(
      (c.input.maintenance_item ?? []).map((m) => ({ notes: null, ...m, ...(m.last_done_date || m.last_done_hours != null ? maintenanceNextDue(m) : {}) })) as unknown as MaintenanceItem[],
      ads.map((a) => {
        const stored = a.status === "complied" ? computeNextDue({ ...a, status: a.status as AdStatus }) : { next_due_date: a.next_due_date ?? null, next_due_hours: a.next_due_hours ?? null };
        return { ...a, ...stored, verified_report_page_id: null, verified_at: null };
      }) as AdLite[],
      currents,
    );
  } finally {
    mock.timers.reset();
  }
}

test("differential: legacy status.ts against computeStatus, both ways, reported by reason", (t) => {
  const counts = new Map<string, number>();
  const examples = new Map<string, string>();
  const note = (why: string, example: string) => {
    counts.set(why, (counts.get(why) ?? 0) + 1);
    if (!examples.has(why)) examples.set(why, example);
  };
  let compared = 0;
  let engineOnly = 0;
  let meterOnly = 0;
  for (const c of all) {
    const snap = computeStatus(c.input, c.today);
    const byKey = new Map(snap.items.map((i) => [i.key, i]));
    // Pass 1, the rules: legacy given the engine's meters, so a difference is a 09 §3 rule, not a meter.
    const legacy = runLegacy(c, { tach: snap.meters.tach.stitched, hobbs: snap.meters.hobbs.stitched, airframe: snap.meters.airframe.stitched, hobbsEstimated: snap.meters.hobbs.stitched == null });
    const listed = new Set<string>();
    const ruleDiffers = new Set<string>();
    for (const l of legacy) {
      const key = `${l.source === "ad" ? "ad" : "mx"}:${l.id}`;
      listed.add(key);
      const e = byKey.get(key);
      compared++;
      const engine = e ? URGENCY_OF[e.status] : "not a due item";
      if (engine === l.urgency) continue;
      ruleDiffers.add(key);
      note(e ? reason(c, snap, key, l.urgency) : "not a due item in the engine (09 §3.2)", `${c.name} ${key}: status.ts ${l.urgency}, engine ${engine}`);
    }
    // The other way: engine due items (documents aside, they are not on these lists) that legacy does not list.
    for (const e of snap.items) {
      if (e.source === "document" || listed.has(e.key)) continue;
      compared++;
      engineOnly++;
      note(engineOnlyReason(c, e.key), `${c.name} ${e.key}: engine ${URGENCY_OF[e.status]}, not on the status.ts list`);
    }
    // Pass 2, the meters: legacy with the reconciler's meters, as Capacitor runs it. Items that agreed on the engine's
    // meters but not on these differ because of meter reconciliation (hobbs projection, unconfirmed or estimate rows).
    for (const l of runLegacy(c, reconciledCurrents(c))) {
      const key = `${l.source === "ad" ? "ad" : "mx"}:${l.id}`;
      const e = byKey.get(key);
      if (!e || ruleDiffers.has(key) || URGENCY_OF[e.status] === l.urgency) continue;
      meterOnly++;
      note("meters: the reconciler's current hours differ from the engine's recorded readings (09 §3.1)", `${c.name} ${key}: status.ts ${l.urgency}, engine ${URGENCY_OF[e.status]}`);
    }
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  t.diagnostic(`status.ts vs computeStatus: ${total} of ${compared} items differ (${engineOnly} only in the engine, ${meterOnly} only on the reconciler's meters)`);
  for (const [why, n] of [...counts].sort((a, b) => b[1] - a[1])) t.diagnostic(`  ${n} × ${why} (e.g. ${examples.get(why)})`);
  assert.ok(compared > 5000, `${compared} items compared`);
  // Both directions are exercised: the fuzz file has applying and not-applying ADs, one-time and recurring.
  assert.ok(engineOnly > 0, "the report sees items only the engine tracks");
  assert.ok([...counts.keys()].some((k) => k.includes("marked not_applicable")), "a recurring Does not apply AD is reported");
  // The legacy engine is known to differ (it predates 09 §3); this pins that the report runs and finds them, so the
  // owner's Capacitor drain decision (M1) has the list. The web no longer uses it (test above).
  assert.ok(total > 0, "status.ts now agrees everywhere: retire this report and lib/status.ts buildStatusItems");
});
