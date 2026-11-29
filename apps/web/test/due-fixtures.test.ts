import { test } from "node:test";
import assert from "node:assert/strict";
import { build, stale } from "../../../packages/shared/scripts/build-due-fixtures";
import { FUZZ_COUNT, FUZZ_SEED } from "../../../packages/shared/scripts/due-fuzz";
import { ALGO_VERSION } from "../src/lib/due/engine";

const files = Object.fromEntries(Object.entries(build()).map(([f, t]) => [f, JSON.parse(t)]));

test("due fixtures: committed files are current and cover the phase 1 rules", () => {
  assert.deepEqual(stale(), [], "fixtures are stale: cd apps/web && node --import tsx ../../packages/shared/scripts/build-due-fixtures.ts");
  const curated = Object.entries(files).filter(([f]) => f !== "due-fuzz.json.gz").map(([, f]) => f);
  const cases = curated.flatMap((f) => f.cases);
  assert.ok(cases.length >= 60, `${cases.length} cases`);
  for (const [name, f] of Object.entries(files)) {
    assert.ok(f.rule, name);
    // The Kotlin port asserts the same number (DueFixturesTest), so a rule change cannot pass with stale views.
    assert.equal(f.algoVersion, ALGO_VERSION, name);
  }
  for (const [name, f] of Object.entries(files)) {
    if (name === "due-fuzz.json.gz") continue;
    // Every case carries the whole body (`full`) next to its readable view, except files whose view is the whole body.
    const keys = name.startsWith("snapshot-") ? ["name", "today", "input", "expected"] : ["name", "today", "input", "expected", "full"];
    for (const c of f.cases) assert.deepEqual(Object.keys(c), keys, `${name}: ${c.name}`);
  }
  const names = cases.map((c) => c.name).join("\n");
  for (const topic of [/both limits/, /calendar month/, /stale/, /no record/, /unconfirmed/, /due soon/])
    assert.match(names, topic);
});

test("due fixtures: `full` is the whole status body the view was taken from", () => {
  const c = files["due-hours.json"].cases[0];
  assert.equal(c.full.algoVersion, ALGO_VERSION);
  assert.deepEqual(c.expected.meters, c.full.meters);
  assert.deepEqual(c.expected.items.map((i: { key: string }) => i.key), c.full.items.map((i: { key: string }) => i.key));
});

test("due-fuzz: about 2,000 seeded cases with the whole body, one per line", () => {
  const f = files["due-fuzz.json.gz"];
  assert.equal(f.seed, FUZZ_SEED);
  assert.equal(f.count, FUZZ_COUNT);
  assert.equal(f.cases.length, FUZZ_COUNT);
  assert.ok(FUZZ_COUNT >= 2000);
  assert.equal(new Set(f.cases.map((c: { name: string }) => c.name)).size, FUZZ_COUNT);
  // The inputs reach every situation, rate basis and status, and some plans and planned visits.
  const seen = (pick: (c: { expected: { situation: string; rate: { basis: string }; items: { status: string }[] } }) => string[]) =>
    new Set(f.cases.flatMap(pick));
  assert.deepEqual([...seen((c) => [c.expected.situation])].sort(), ["all_clear", "annual_month", "attention", "in_shop", "preparing_sale", "setup"]);
  assert.deepEqual([...seen((c) => [c.expected.rate.basis])].sort(), ["none", "owner_estimate", "trailing_365", "trailing_90", "trailing_90_hobbs"]);
  assert.deepEqual([...seen((c) => c.expected.items.map((i) => i.status))].sort(), ["current", "due_soon", "no_record", "overdue"]);
  assert.ok(f.cases.filter((c: { plan?: unknown }) => c.plan).length > 100);
  assert.ok(f.cases.some((c: { expected: { visits: { planned: { atRisk: unknown[] }[] } } }) => c.expected.visits.planned.some((v) => v.atRisk.length)));
});

test("snapshot-N734DM-2026-11-18: verdict, 11 items, 2 suggested visits (09 §7)", () => {
  const [c] = files["snapshot-N734DM-2026-11-18.json"].cases;
  assert.equal(c.today, "2026-11-18");
  assert.equal(c.expected.aircraftId, "ac-n734dm");
  assert.equal(c.expected.items.length, 11);
  assert.equal(c.expected.visits.suggested.length, 2);
  assert.deepEqual(c.expected.visits.suggested.map((v: { weekOf: string }) => v.weekOf), ["2026-12-07", "2027-02-22"]);
  assert.equal(c.expected.verdict.text, "1 item has lapsed: VOR check, 7 days ago (IFR only).");
});

test("visit-risk: a visit whose week is after a first date is at risk; overdue, done and unconfirmed are not", () => {
  const byName = (n: string) => files["visit-risk.json"].cases.find((c: { name: string }) => c.name.startsWith(n)).expected;
  const risk = (n: string) => byName(n).visits.planned.flatMap((v: { atRisk: { itemKey: string }[] }) => v.atRisk.map((r) => r.itemKey));
  assert.deepEqual(risk("a planned visit after oil's projected date"), ["mx:mx-oil_change"]);
  assert.deepEqual(risk("a planned visit before every first date"), []);
  assert.deepEqual(risk("a logged flight moves oil ahead"), ["mx:mx-oil_change"]);
  assert.deepEqual(risk("unconfirmed: an AI-read hobbs entry"), []);
  assert.deepEqual(risk("an overdue item in a planned visit"), []);
  assert.deepEqual(risk("an item done at the visit"), ["mx:mx-oil_change"]);
  assert.deepEqual(byName("done and cancelled visits").visits.planned, []);
});
