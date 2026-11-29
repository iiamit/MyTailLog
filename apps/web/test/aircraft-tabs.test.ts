import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { aircraftTabs, canSeeCosts, hoursViews } from "../src/lib/v2/tabs";
import { v1ToV2, v2Rewrite, sectionFor } from "../src/lib/uiV2";

// M6 / 14 D21-D22: five Aircraft sub-tabs for editors and viewers, a sixth (Costs, between W&B and Details) for the
// owner only; Engine history is a view of Hours and engine, and its old address moves there.

const desktop = (tabs: ReturnType<typeof aircraftTabs>) => tabs.filter((t) => !t.phoneOnly).map((t) => t.label);

test("editors and viewers see five Aircraft sub-tabs, never Costs or Engine history", () => {
  for (const tabs of [aircraftTabs("a1", "hours"), aircraftTabs("a1", "details", { isOwner: false })]) {
    assert.deepEqual(desktop(tabs), ["Hours and engine", "Oil analysis", "Equipment", "W&B", "Details"]);
    assert.ok(!tabs.some((t) => t.href.endsWith("/costs") || t.href.endsWith("/engine-history")));
  }
});

test("the owner sees Costs as the sixth sub-tab, between W&B and Details", () => {
  const tabs = aircraftTabs("a1", "costs", { isOwner: true });
  assert.deepEqual(desktop(tabs), ["Hours and engine", "Oil analysis", "Equipment", "W&B", "Costs", "Details"]);
  assert.equal(tabs.find((t) => t.current)?.href, "/aircraft/a1/costs");
});

test("Engine history is a view of Hours and engine at /hours/engine", () => {
  const views = hoursViews("a1", "engine");
  assert.deepEqual(views.map((v) => v.href), ["/aircraft/a1/hours", "/aircraft/a1/hours/engine"]);
  assert.equal(views.find((v) => v.current)?.label, "Engine history");
  assert.equal(v2Rewrite("/aircraft/a1/hours/engine"), "/v2/aircraft/a1/hours/engine");
  assert.equal(sectionFor("hours"), "aircraft");
});

test("the old /engine-history address moves to /hours/engine (308)", () => {
  assert.equal(v1ToV2("/aircraft/a1/engine-history", new URLSearchParams()), "/aircraft/a1/hours/engine");
  assert.equal(v1ToV2("/aircraft/a1/engine-history/", new URLSearchParams()), "/aircraft/a1/hours/engine");
});

test("only the owner may see Costs; the page gates on the same rule", () => {
  assert.equal(canSeeCosts({ isOwner: true }), true);
  assert.equal(canSeeCosts({ isOwner: false }), false, "editor or viewer");
  assert.equal(canSeeCosts(null), false, "no access");
  assert.equal(canSeeCosts(undefined), false);
  const src = readFileSync(new URL("../src/app/(v2)/v2/aircraft/[id]/costs/page.tsx", import.meta.url), "utf8");
  assert.match(src, /if \(!canSeeCosts\(context\)\) notFound\(\);/);
  for (const route of ["expenses/route.ts", "expenses/import/route.ts"]) {
    const api = readFileSync(new URL(`../src/app/api/aircraft/[id]/${route}`, import.meta.url), "utf8");
    assert.match(api, /ownerAccess\(req, id, "owner"\)/, `${route} is owner only`);
  }
});
