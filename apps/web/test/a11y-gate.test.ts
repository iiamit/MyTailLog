import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findingsFrom, gate, regionsOf, staleAcross, validateBaseline, SCHEMES, type BaselineEntry } from "../e2e/a11y-gate";
import { baselineReport } from "../e2e/a11y-baseline-report";
import { aircraftRoutes, accountRoutes } from "../e2e/v2-route-list";

// TST-05: the rules v2-a11y.spec.ts applies to axe results. A seeded serious violation must fail the gate.
const axe = (id: string, impact: string, ...targets: string[]) => ({
  id, impact, help: `${id} help`, nodes: (targets.length ? targets : ["main > button:nth-child(2)"]).map((t) => ({ target: [t] })),
});

test("a seeded serious or critical violation blocks; moderate and minor do not", () => {
  const findings = [
    ...findingsFrom("status", "light", [axe("button-name", "critical"), axe("color-contrast", "serious")]),
    ...findingsFrom("status", "light", [axe("region", "moderate"), axe("landmark-unique", "minor")]),
  ];
  const r = gate(findings, []);
  assert.deepEqual(r.blocking.map((f) => f.rule), ["button-name", "color-contrast"]);
  assert.deepEqual(r.informational.map((f) => f.rule), ["region", "landmark-unique"]);
  assert.equal(r.blocking[0].target, "main > button:nth-child(2)");
});

test("every failing element is its own finding, past axe's first five", () => {
  const targets = Array.from({ length: 8 }, (_, i) => `li:nth-child(${i + 1})`);
  const findings = findingsFrom("hangar", "forced", [axe("color-contrast", "serious", ...targets)]);
  assert.equal(findings.length, 8);
  assert.equal(findings[7].target, "li:nth-child(8)");
});

test("the baseline covers a known violation by route, scheme and rule, with a scheme wildcard", () => {
  const baseline: BaselineEntry[] = [
    { route: "logbooks/map", scheme: "forced", rule: "color-contrast", reason: "WEB-17 forced-colours map" },
    { route: "hangar", scheme: "*", rule: "aria-allowed-role", reason: "Hangar list button role, WEB-24" },
  ];
  const findings = [
    ...findingsFrom("logbooks/map", "forced", [axe("color-contrast", "serious")]),
    ...findingsFrom("logbooks/map", "light", [axe("color-contrast", "serious")]),
    ...findingsFrom("hangar", "dark", [axe("aria-allowed-role", "serious")]),
  ];
  const r = gate(findings, baseline);
  assert.deepEqual(r.blocking.map((f) => `${f.scheme} ${f.route}`), ["light logbooks/map"], "only the forced scheme is baselined");
  assert.equal(r.baselined.length, 2);
  assert.deepEqual(r.stale, []);
  assert.deepEqual(gate([], baseline, "forced").stale.map((e) => e.route), ["logbooks/map"], "a fixed violation is reported");
});

test("an entry with `within` covers only elements inside that region", () => {
  const rail = "aside.rail";
  const baseline: BaselineEntry[] = [{ route: "*", scheme: "forced", rule: "color-contrast", within: rail, reason: "WEB-17 cover colours in the rail" }];
  assert.deepEqual(regionsOf(baseline), [rail]);
  const violations = [axe("color-contrast", "serious", ".text-\\[24px\\]", "main .new-thing")];
  // The spec works out, in the page, which baseline regions hold each element.
  const findings = findingsFrom("status", "forced", violations, { ".text-\\[24px\\]": [rail], "main .new-thing": [] });
  const r = gate(findings, baseline, "forced");
  assert.deepEqual(r.baselined.map((f) => f.target), [".text-\\[24px\\]"]);
  assert.deepEqual(r.blocking.map((f) => f.target), ["main .new-thing"], "a new element outside the rail still fails");
});

test("an entry for every route must name the shared region it covers", () => {
  assert.throws(() => validateBaseline([{ route: "*", scheme: "*", rule: "label-content-name-mismatch", reason: "shared shell, WEB-01" }]), /within/);
  validateBaseline([{ route: "*", scheme: "*", rule: "label-content-name-mismatch", within: "aside.rail", reason: "shared shell, WEB-01" }]);
});

test("an every-scheme entry is stale only when no scheme used it, and only once all three ran", () => {
  const baseline: BaselineEntry[] = [
    { route: "*", scheme: "*", rule: "label-content-name-mismatch", within: "aside.rail", reason: "rail tabs, WEB-01 and WEB-02" },
    { route: "aircraft/new", scheme: "*", rule: "scrollable-region-focusable", reason: "setup preview, WEB-05" },
  ];
  const darkOnly = findingsFrom("status", "dark", [axe("label-content-name-mismatch", "serious", ".mr-0")], { ".mr-0": ["aside.rail"] });
  // No single scheme run calls a "*" entry stale, even one that matched nothing in that scheme.
  for (const s of SCHEMES) assert.deepEqual(gate(s === "dark" ? darkOnly : [], baseline, s).stale, []);
  // Across all three: the rail entry was used (in dark), the setup entry was not.
  assert.deepEqual(staleAcross(baseline, darkOnly, SCHEMES).map((e) => e.rule), ["scrollable-region-focusable"]);
  // A partial run (forced crashed) judges nothing that applies to forced.
  assert.deepEqual(staleAcross(baseline, darkOnly, ["light", "dark"]), []);
  const report = baselineReport(baseline, { light: [], dark: darkOnly, forced: [] });
  assert.match(report, /1 baseline entry no longer matches/);
  assert.match(report, /\* \/aircraft\/new scrollable-region-focusable/);
  assert.match(baselineReport(baseline, { dark: darkOnly }), /Scheme runs missing: light, forced/);
});

test("baseline entries need a reason and a known scheme; the committed baseline is valid", () => {
  assert.throws(() => validateBaseline([{ route: "status", scheme: "light", rule: "x", reason: "" }]), /reason/);
  assert.throws(() => validateBaseline([{ route: "status", scheme: "sepia" as never, rule: "x", reason: "a long enough reason" }]), /scheme/);
  const committed = JSON.parse(readFileSync(new URL("../e2e/a11y-baseline.json", import.meta.url), "utf8")).entries as BaselineEntry[];
  validateBaseline(committed);
  const routes = new Set([...aircraftRoutes, ...accountRoutes, "*"]);
  for (const e of committed) assert.ok(routes.has(e.route), `baseline route ${e.route} is a scanned route`);
  for (const e of committed) assert.ok(e.within, `${e.rule} on /${e.route} names the region it covers, so new elements elsewhere still fail`);
  assert.deepEqual(SCHEMES, ["light", "dark", "forced"]);
});
