import { test, mock } from "node:test";
mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-06T00:00:00Z") });
import assert from "node:assert/strict";
import {
  DESIGN_COOKIE,
  THEME_COOKIE,
  UI_COOKIE,
  UI_V2_NEW_ACCOUNTS_SINCE,
  decideV2,
  designCacheValue,
  parseCutover,
  parseLegacy,
  pendingChoice,
  readDesignCache,
  resolveDesign,
  type DesignPrefs,
} from "../src/lib/uiV2";

// GRO-01 (M4): accounts created after the cut-over get the new design by default; existing owners keep theirs;
// an explicit choice always wins. WEB-08: the choice lives in profile.preferences and the cookie is a cache.

const CUTOVER = parseCutover("2026-12-01")!;
const NEW = "2026-12-03T10:00:00Z";
const OLD = "2025-04-01T10:00:00Z";
const decide = (choice: "v1" | "v2" | null, accountCreatedAt: string | null, newAccountsSince: number | null = CUTOVER) =>
  decideV2({ choice, accountCreatedAt, globalDefault: false, newAccountsSince });

test("a new account gets the new design by default", () => {
  assert.equal(decide(null, NEW), true);
  assert.equal(decide(null, "2026-12-01T00:00:00Z"), true, "on the cut-over instant counts as new");
});

test("an existing account keeps the current design", () => {
  assert.equal(decide(null, OLD), false);
  assert.equal(decide(null, "2026-11-30T23:59:59Z"), false);
  assert.equal(decide(null, null), false, "no creation date: unchanged");
  assert.equal(decide(null, "not a date"), false);
});

test("an explicit choice always wins over the cohort default", () => {
  assert.equal(decide("v1", NEW), false, "Switch back keeps v1 for a new account");
  assert.equal(decide("v2", OLD), true, "Try the new design works for an existing account");
  assert.equal(decideV2({ choice: "v1", accountCreatedAt: NEW, globalDefault: true, newAccountsSince: CUTOVER }), false, "even after the global flip");
});

test("unset cut-over is off: nobody changes", () => {
  assert.equal(decide(null, NEW, null), false);
  assert.equal(decide(null, OLD, null), false);
  assert.equal(UI_V2_NEW_ACCOUNTS_SINCE, null, "no UI_V2_NEW_ACCOUNTS_SINCE in the test environment");
  assert.equal(decideV2({ choice: null, accountCreatedAt: NEW, globalDefault: false }), false, "the env default is off");
  assert.equal(decideV2({ choice: null, accountCreatedAt: OLD, globalDefault: true, newAccountsSince: null }), true, "the global flip covers everyone");
});

test("the cut-over value parses strictly", () => {
  assert.equal(parseCutover(undefined), null);
  assert.equal(parseCutover(""), null);
  assert.equal(parseCutover("soon"), null);
  assert.equal(parseCutover("12/01/2026"), null);
  assert.equal(parseCutover("2026-12-01"), Date.parse("2026-12-01T00:00:00Z"));
  assert.equal(parseCutover(" 2026-12-01T08:30:00Z "), Date.parse("2026-12-01T08:30:00Z"));
  assert.equal(parseCutover("2026-12-01T08:30:00-05:00"), Date.parse("2026-12-01T13:30:00Z"));
});

const U = "3f2a9c1b-0d4e-4c5f-9a8b-112233445566";
const OTHER = "99999999-0d4e-4c5f-9a8b-112233445566";

test("the cache cookie is bound to the signed-in user", () => {
  assert.equal(readDesignCache(designCacheValue("v2", U), U), "v2");
  assert.equal(readDesignCache(designCacheValue(null, U), U), null, "auto: no choice");
  assert.equal(readDesignCache(designCacheValue("v1", OTHER), U), undefined, "another user's cache is a miss");
  assert.equal(readDesignCache("v2", U), undefined, "a legacy value is a miss");
  assert.equal(readDesignCache(undefined, U), undefined);
});

function harness(prefs: DesignPrefs | null | undefined, saveOk = true) {
  const calls = { loads: 0, saves: [] as unknown[] };
  return {
    calls,
    deps: {
      userId: U,
      accountCreatedAt: OLD,
      globalDefault: false,
      newAccountsSince: CUTOVER,
      loadPrefs: async () => (calls.loads++, prefs),
      savePrefs: async (patch: unknown) => (calls.saves.push(patch), saveOk),
    },
  };
}

test("a fresh browser picks up the choice saved on another one", async () => {
  const { calls, deps } = harness({ ui_design: "v2", ui_theme: "dark" });
  const r = await resolveDesign({ ...deps, cache: undefined, legacy: undefined, theme: undefined });
  assert.equal(r.v2, true, "the saved choice follows the owner");
  assert.equal(calls.loads, 1);
  assert.deepEqual(calls.saves, []);
  assert.deepEqual(r.set.map((c) => [c.name, c.value]), [[DESIGN_COOKIE, designCacheValue("v2", U)], [THEME_COOKIE, "dark"]]);
});

test("a cached choice needs no profile read", async () => {
  const { calls, deps } = harness({ ui_design: "v1" });
  const r = await resolveDesign({ ...deps, cache: designCacheValue("v2", U), legacy: undefined, theme: undefined });
  assert.equal(r.v2, true);
  assert.equal(calls.loads, 0);
  assert.deepEqual(r.set, []);
});

test("no saved choice caches 'auto' and applies the cohort default", async () => {
  const fresh = harness(null);
  const r = await resolveDesign({ ...fresh.deps, accountCreatedAt: NEW, cache: undefined, legacy: undefined, theme: undefined });
  assert.equal(r.v2, true, "a new account lands in D");
  assert.equal(r.set[0].value, designCacheValue(null, U));
  const auto = await resolveDesign({ ...fresh.deps, cache: designCacheValue(null, U), legacy: undefined, theme: undefined });
  assert.equal(auto.v2, false, "an existing account keeps v1 from the cache too");
});

test("a legacy browser choice is copied into the profile once, then dropped", async () => {
  const { calls, deps } = harness({ notify_due: true });
  const r = await resolveDesign({ ...deps, cache: undefined, legacy: "v2", theme: "light" });
  assert.equal(r.v2, true);
  assert.deepEqual(calls.saves, [{ ui_design: "v2", ui_theme: "light" }]);
  assert.deepEqual(r.remove, [UI_COOKIE]);
  assert.equal(r.set[0].value, designCacheValue("v2", U));
});

test("the profile's choice beats a stale legacy cookie", async () => {
  const { calls, deps } = harness({ ui_design: "v1" });
  const r = await resolveDesign({ ...deps, accountCreatedAt: NEW, cache: undefined, legacy: "v2", theme: undefined });
  assert.equal(r.v2, false);
  assert.deepEqual(calls.saves, []);
  assert.deepEqual(r.remove, [UI_COOKIE]);
});

test("a failed copy keeps the legacy cookie and caches nothing", async () => {
  const { deps } = harness({}, false);
  const r = await resolveDesign({ ...deps, cache: undefined, legacy: "v2", theme: undefined });
  assert.equal(r.v2, true, "the browser's choice still applies");
  assert.deepEqual(r.set, []);
  assert.deepEqual(r.remove, []);
});

test("an unreadable profile falls back to the browser and retries next time", async () => {
  const { deps } = harness(undefined);
  const r = await resolveDesign({ ...deps, cache: undefined, legacy: "v1", theme: undefined });
  assert.equal(r.v2, false);
  assert.deepEqual(r.set, []);
  const thrown = await resolveDesign({ ...deps, loadPrefs: async () => { throw new Error("down"); }, cache: undefined, legacy: undefined, theme: undefined });
  assert.equal(thrown.v2, false);
});

// A choice POST /api/ui could not save (signed out, or the profile write failed) must not be lost to an older
// saved choice on the next request.
test("a pending browser choice beats the older saved choice and is copied over it", async () => {
  const { calls, deps } = harness({ ui_design: "v2", notify_due: true });
  const r = await resolveDesign({ ...deps, cache: undefined, legacy: pendingChoice("v1"), theme: undefined });
  assert.equal(r.v2, false, "the latest Switch back wins");
  assert.deepEqual(calls.saves, [{ ui_design: "v1" }]);
  assert.deepEqual(r.remove, [UI_COOKIE]);
  assert.equal(r.set[0].value, designCacheValue("v1", U));
});

test("a pending choice whose copy fails stays in the browser and still applies", async () => {
  const { deps } = harness({ ui_design: "v1" }, false);
  const r = await resolveDesign({ ...deps, cache: undefined, legacy: pendingChoice("v2"), theme: undefined });
  assert.equal(r.v2, true);
  assert.deepEqual(r.set, [], "no cache, so the next request retries the copy");
  assert.deepEqual(r.remove, []);
});

test("a pending choice the profile already holds needs no write", async () => {
  const { calls, deps } = harness({ ui_design: "v2" });
  const r = await resolveDesign({ ...deps, cache: undefined, legacy: pendingChoice("v2"), theme: undefined });
  assert.equal(r.v2, true);
  assert.deepEqual(calls.saves, []);
  assert.deepEqual(r.remove, [UI_COOKIE]);
});

test("the legacy cookie parses plain and pending values only", () => {
  assert.deepEqual(parseLegacy("v1"), { choice: "v1", pending: false });
  assert.deepEqual(parseLegacy("v2!"), { choice: "v2", pending: true });
  assert.deepEqual(parseLegacy("v3!"), { choice: null, pending: false });
  assert.deepEqual(parseLegacy("!"), { choice: null, pending: false });
  assert.deepEqual(parseLegacy(undefined), { choice: null, pending: false });
});
