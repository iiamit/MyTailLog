// Compare the web v1 adapter and public API against the shared due-engine fixtures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { AD_NOT_APPLYING, computeStatus, type DueInput } from "../src/lib/due/engine";
import { apiDueBody, v1StatusItems, v1Summary, v1SummaryOf, URGENCY_OF } from "../src/lib/due/v1";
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
    // (09 §3.2: recurring or open, and never Does not apply / Superseded).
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
        if (byKey.has(`ad:${a.id}`)) add(`${c.name} ad:${a.id}: the engine made a ${a.status} AD a due item`);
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
    if (JSON.stringify(v1SummaryOf(snap)) !== JSON.stringify(v1Summary(items))) add(`${c.name}: v1SummaryOf differs from the listed items`);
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
