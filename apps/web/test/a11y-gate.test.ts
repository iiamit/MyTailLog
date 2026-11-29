import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findingsFrom, gate, validateBaseline, SCHEMES, type BaselineEntry } from "../e2e/a11y-gate";
import { aircraftRoutes, accountRoutes } from "../e2e/v2-route-list";

// TST-05: the rules v2-a11y.spec.ts applies to axe results. A seeded serious violation must fail the gate.
const axe = (id: string, impact: string) => ({ id, impact, help: `${id} help`, nodes: [{ target: ["main > button:nth-child(2)"] }] });

test("a seeded serious or critical violation blocks; moderate and minor do not", () => {
  const findings = [
    ...findingsFrom("status", "light", [axe("button-name", "critical"), axe("color-contrast", "serious")]),
    ...findingsFrom("status", "light", [axe("region", "moderate"), axe("landmark-unique", "minor")]),
  ];
  const r = gate(findings, []);
  assert.deepEqual(r.blocking.map((f) => f.rule), ["button-name", "color-contrast"]);
  assert.deepEqual(r.informational.map((f) => f.rule), ["region", "landmark-unique"]);
  assert.equal(r.blocking[0].targets[0], "main > button:nth-child(2)");
});

test("the baseline covers a known violation by route, scheme and rule, with wildcards", () => {
  const baseline: BaselineEntry[] = [
    { route: "logbooks/map", scheme: "forced", rule: "color-contrast", reason: "WEB-17 forced-colours map" },
    { route: "*", scheme: "*", rule: "aria-allowed-role", reason: "Shared rail button role, WEB-24" },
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

test("baseline entries need a reason and a known scheme; the committed baseline is valid", () => {
  assert.throws(() => validateBaseline([{ route: "status", scheme: "light", rule: "x", reason: "" }]), /reason/);
  assert.throws(() => validateBaseline([{ route: "status", scheme: "sepia" as never, rule: "x", reason: "a long enough reason" }]), /scheme/);
  const committed = JSON.parse(readFileSync(new URL("../e2e/a11y-baseline.json", import.meta.url), "utf8")).entries as BaselineEntry[];
  validateBaseline(committed);
  const routes = new Set([...aircraftRoutes, ...accountRoutes, "*"]);
  for (const e of committed) assert.ok(routes.has(e.route), `baseline route ${e.route} is a scanned route`);
  assert.deepEqual(SCHEMES, ["light", "dark", "forced"]);
});
