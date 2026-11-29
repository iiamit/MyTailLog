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
import { apiDueBody, v1StatusItems, URGENCY_OF } from "../src/lib/due/v1";
import { buildStatusItems, type AdLite } from "../src/lib/status";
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

test("differential: the v1 adapter agrees with computeStatus on every fixture input (zero divergence)", () => {
  const diverged: string[] = [];
  let compared = 0;
  for (const c of all) {
    const snap = computeStatus(c.input, c.today);
    const byKey = new Map(snap.items.map((i) => [i.key, i]));
    for (const v of v1StatusItems(snap, c.input)) {
      const e = byKey.get(`${v.source === "ad" ? "ad" : "mx"}:${v.id}`)!;
      compared++;
      const want = { urgency: URGENCY_OF[e.status], nextDueDate: e.calendar?.dueDate ?? null, nextDueHours: e.hours?.dueAt ?? null, lastDoneDate: e.lastDone?.date ?? null };
      const got = { urgency: v.urgency, nextDueDate: v.nextDueDate, nextDueHours: v.nextDueHours, lastDoneDate: v.lastDoneDate };
      if (JSON.stringify(want) !== JSON.stringify(got)) diverged.push(`${c.name} ${e.key}: v1 ${JSON.stringify(got)} engine ${JSON.stringify(want)}`);
    }
    // The public API: every tracked directive and inspection carries the engine's urgency; the summary is its counts.
    const api = apiDueBody(snap, c.input);
    const tracked = [...api.inspections, ...api.airworthiness_directives.filter((d) => d.urgency !== "none" || byKey.has(`ad:${(c.input.ad_compliance ?? []).find((a) => a.reference === d.reference)?.id}`))];
    const overdue = tracked.filter((x) => x.urgency === "overdue").length;
    if (api.summary.overdue !== overdue || api.summary.nothing_overdue !== (overdue === 0) || api.summary.airworthy !== api.summary.nothing_overdue)
      diverged.push(`${c.name}: summary ${JSON.stringify(api.summary)} vs ${overdue} overdue`);
    if (api.as_of !== c.today) diverged.push(`${c.name}: as_of ${api.as_of}`);
  }
  assert.ok(compared > 5000, `${compared} items compared`);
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

test("differential: legacy status.ts against computeStatus, reported by reason", (t) => {
  const counts = new Map<string, number>();
  const examples = new Map<string, string>();
  let compared = 0;
  for (const c of all) {
    const snap = computeStatus(c.input, c.today);
    // Capacitor's inputs: the item rows as stored (the v1 write path stores next due from the last done), recurring
    // ADs that apply (next due stored from the compliance), and the meters (here the engine's, to isolate the rules).
    const ads = (c.input.ad_compliance ?? []).filter((a) => a.recurring && !["not_applicable", "superseded"].includes(a.status));
    mock.timers.enable({ apis: ["Date"], now: Date.parse(`${c.today}T12:00:00Z`) });
    let legacy;
    try {
      legacy = buildStatusItems(
        (c.input.maintenance_item ?? []).map((m) => ({ notes: null, ...m, ...(m.last_done_date || m.last_done_hours != null ? maintenanceNextDue(m) : {}) })) as unknown as MaintenanceItem[],
        ads.map((a) => {
          const stored = a.status === "complied" ? computeNextDue({ ...a, status: a.status as AdStatus }) : { next_due_date: a.next_due_date ?? null, next_due_hours: a.next_due_hours ?? null };
          return { ...a, ...stored, verified_report_page_id: null, verified_at: null };
        }) as AdLite[],
        { tach: snap.meters.tach.stitched, hobbs: snap.meters.hobbs.stitched, airframe: snap.meters.airframe.stitched, hobbsEstimated: snap.meters.hobbs.stitched == null },
      );
    } finally {
      mock.timers.reset();
    }
    const byKey = new Map(snap.items.map((i) => [i.key, i]));
    for (const l of legacy) {
      const key = `${l.source === "ad" ? "ad" : "mx"}:${l.id}`;
      const e = byKey.get(key);
      compared++;
      const engine = e ? URGENCY_OF[e.status] : "not a due item";
      if (engine === l.urgency) continue;
      const why = e ? reason(c, snap, key, l.urgency) : "not a due item in the engine (09 §3.2)";
      counts.set(why, (counts.get(why) ?? 0) + 1);
      if (!examples.has(why)) examples.set(why, `${c.name} ${key}: status.ts ${l.urgency}, engine ${engine}`);
    }
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  t.diagnostic(`status.ts vs computeStatus: ${total} of ${compared} items differ`);
  for (const [why, n] of [...counts].sort((a, b) => b[1] - a[1])) t.diagnostic(`  ${n} × ${why} (e.g. ${examples.get(why)})`);
  assert.ok(compared > 5000, `${compared} items compared`);
  // The legacy engine is known to differ (it predates 09 §3); this pins that the report runs and finds them, so the
  // owner's Capacitor drain decision (M1) has the list. The web no longer uses it (test above).
  assert.ok(total > 0, "status.ts now agrees everywhere: retire this report and lib/status.ts buildStatusItems");
});
