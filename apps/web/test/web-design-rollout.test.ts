import { test, mock } from "node:test";
mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-06T00:00:00Z") });
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { classicDesignAvailable, designCacheValue, readDesignCache, resolveDesign, WEB_DESIGN_START as START, WEB_DESIGN_END as END, type DesignPrefs, pendingChoice } from "../src/lib/uiV2";
import { handleUiChoice } from "../src/lib/uiChoice";
const USER = "12345678-1234-1234-1234-123456789012";
const OLD = "2025-01-01T00:00:00Z";
function owner(prefs: DesignPrefs | undefined = {}, ok = true) {
  const writes: DesignPrefs[] = [];
  const state = { ...prefs };
  const deps = { userId: USER, accountCreatedAt: OLD, cache: undefined, legacy: undefined, theme: undefined, globalDefault: false, newAccountsSince: null,
    loadPrefs: async () => prefs === undefined ? undefined : state,
    savePrefs: async (patch: DesignPrefs) => { writes.push(patch); if (ok) Object.assign(state, patch); return ok; } };
  return { deps, writes, state };
}
test("launch invalidates pre-launch caches and switches old classic and default accounts once", async () => {
  for (const choice of ["v1", undefined] as const) {
    const h = owner({ ui_design: choice, notify_due: true });
    assert.equal((await resolveDesign({ ...h.deps, now: START - 1 })).v2, false);
    const r = await resolveDesign({ ...h.deps, cache: designCacheValue(choice ?? null, USER, START - 1), now: START });
    assert.equal(r.v2, true);
    assert.equal(h.state.ui_design_welcome, true);
    assert.equal(h.state.notify_due, true);
    assert.equal(h.state.ui_design_rollout, "2026-12");
    const writes = h.writes.length;
    assert.equal((await resolveDesign({ ...h.deps, cache: r.set[0].value, now: START + 1 })).v2, true);
    assert.equal(h.writes.length, writes);
  }
});
test("existing voluntary new-design users and new signups receive no migration notice", async () => {
  const early = owner({ ui_design: "v2" });
  await resolveDesign({ ...early.deps, now: START });
  assert.equal(early.state.ui_design_welcome, false);
  const cohort = owner();
  await resolveDesign({ ...cohort.deps, accountCreatedAt: new Date(START - 50).toISOString(), newAccountsSince: START - 100, now: START });
  assert.equal(cohort.state.ui_design_welcome, false, "existing signup-cohort users already used v2");
  const global = owner();
  await resolveDesign({ ...global.deps, globalDefault: true, now: START });
  assert.equal(global.state.ui_design_welcome, false, "an existing v2 default is not an automatic layout change");
  const fresh = owner();
  await resolveDesign({ ...fresh.deps, accountCreatedAt: new Date(START).toISOString(), now: START });
  assert.equal(fresh.state.ui_design_welcome, false);
});
test("explicit post-launch classic choice follows the account until exact sunset", async () => {
  const h = owner({ ui_design: "v1", ui_design_chosen_at: new Date(START + 1).toISOString(), ui_design_rollout: "2026-12", ui_design_welcome: false });
  assert.equal((await resolveDesign({ ...h.deps, now: START + 2 })).v2, false);
  const cache = designCacheValue("v1", USER, END - 1);
  assert.equal((await resolveDesign({ ...h.deps, cache, now: END - 1 })).v2, false);
  assert.equal(readDesignCache(cache, USER, END), undefined);
  assert.equal((await resolveDesign({ ...h.deps, cache, now: END })).v2, true);
  assert.equal(classicDesignAvailable(END - 1), true);
  assert.equal(classicDesignAvailable(END), false);
  assert.equal(h.state.ui_design_welcome, false, "dismissal stays dismissed across cache epochs");
});
test("failed migration retries and pending explicit post-launch opt-back is preserved", async () => {
  const h = owner({ ui_design: "v1" }, false);
  const r = await resolveDesign({ ...h.deps, now: START });
  assert.equal(r.v2, true);
  assert.deepEqual(r.set, [], "never cache an unsaved migration");
  const pending = owner({ ui_design: "v2" });
  const p = await resolveDesign({ ...pending.deps, legacy: pendingChoice("v1", START + 1), now: START + 2 });
  assert.equal(p.v2, false);
  assert.equal(pending.state.ui_design, "v1");
});
test("welcome dismissal persists server-side and refuses cross-site or failed saves", async () => {
  const form = (site = "same-origin") => new NextRequest("https://mytaillog.com/api/ui", { method: "POST", headers: { "sec-fetch-site": site }, body: new URLSearchParams({ dismiss_welcome: "1", next: "/aircraft/a/logbooks/map?stop=e" }) });
  const patches: DesignPrefs[] = [];
  const deps = { user: async () => ({ id: USER }), savePrefs: async (_id: string, p: DesignPrefs) => { patches.push(p); return true; } };
  assert.equal((await handleUiChoice(form(), deps)).status, 303);
  assert.deepEqual(patches, [{ ui_design_welcome: false }]);
  assert.equal((await handleUiChoice(form("cross-site"), deps)).status, 403);
  assert.equal((await handleUiChoice(form(), { ...deps, savePrefs: async () => false })).status, 503);
});

test("malformed and future pending timestamps never throw or preserve old choices", async () => {
  for (const timestamp of ["9".repeat(400), "9007199254740991", String(START + 9999999)]) {
    const h = owner({ ui_design: "v1" });
    const r = await resolveDesign({ ...h.deps, legacy: `v1!${timestamp}`, now: START });
    assert.equal(r.v2, true);
    assert.equal(h.state.ui_design_welcome, true);
  }
});
test("expired classic POSTs save v2 and preserve a safe deep-link redirect", async () => {
  const patches: DesignPrefs[] = [];
  const req = new NextRequest("https://mytaillog.com/api/ui", { method: "POST", headers: { "sec-fetch-site": "same-origin" }, body: new URLSearchParams({ design: "v1", next: "/aircraft/a/logbooks/map?stop=e" }) });
  const r = await handleUiChoice(req, { now: () => END, user: async () => ({ id: USER }), savePrefs: async (_id, p) => { patches.push(p); return true; } });
  assert.equal(patches[0].ui_design, "v2");
  assert.ok(r.headers.get("location")?.endsWith("/aircraft/a/logbooks/map?stop=e"));
});

test("design-dependent redirects are temporary and never cache a loop when switching back", async () => {
  const { withUiV2 } = await import("../src/lib/supabase/middleware");
  const { NextResponse } = await import("next/server");
  const request = (path: string, choice: "v1" | "v2") => new NextRequest(`https://mytaillog.com${path}`, {
    headers: { cookie: `mtl_design=${designCacheValue(choice, USER)}` },
  });
  for (const [classic, modern] of [["/dashboard", "/hangar"], ["/profile", "/account/settings"]]) {
    const forward = await withUiV2(request(classic, "v2"), NextResponse.next(), {} as never, { id: USER, created_at: OLD } as never);
    assert.equal(forward.status, 307, "a reversible design choice is not a permanent route move");
    assert.equal(forward.headers.get("Cache-Control"), "private, no-store");
    assert.ok(forward.headers.get("location")?.endsWith(modern));
    const back = await withUiV2(request(modern, "v1"), NextResponse.next(), {} as never, { id: USER, created_at: OLD } as never);
    assert.equal(back.status, 307);
    assert.equal(back.headers.get("Cache-Control"), "private, no-store");
    assert.ok(back.headers.get("location")?.endsWith(`${classic}?ui=v1`));
    const settled = await withUiV2(request(`${classic}?ui=v1`, "v1"), NextResponse.next(), {} as never, { id: USER, created_at: OLD } as never);
    assert.equal(settled.headers.get("location"), null, "after switching back the classic route renders instead of redirecting again");
  }
});

test("switching to v2 clears the classic cache escape while preserving the selected record", async () => {
  const req = new NextRequest("https://mytaillog.com/api/ui", { method: "POST", headers: { "sec-fetch-site": "same-origin" }, body: new URLSearchParams({ design: "v2", next: "/aircraft/a/logbooks/map?ui=v1&stop=e#date" }) });
  const r = await handleUiChoice(req, { user: async () => ({ id: USER }), savePrefs: async () => true });
  assert.ok(r.headers.get("location")?.endsWith("/aircraft/a/logbooks/map?stop=e#date"));
});
