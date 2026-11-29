// Spec oracle (TST-07): packages/shared/fixtures/oracle.json holds the worked examples of 09 §3 and 12 §4 with
// expected values written by hand from the spec. The other due fixtures are generated from this engine, so a rule bug
// would regenerate them and the Kotlin port would copy it; these cases break that loop. DueOracleTest.kt runs the same
// file on the Android host and the iOS simulator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALGO_VERSION, computeStatus, type DueInput } from "../src/lib/due/engine";

type OracleCase = { name: string; spec: string; today: string; input: DueInput; expect: Record<string, unknown> };
const oracle = JSON.parse(readFileSync(new URL("../../../packages/shared/fixtures/oracle.json", import.meta.url), "utf8")) as {
  algoVersion: number; cases: OracleCase[];
};

/**
 * Resolves an oracle path: `a.b`, `a[2]`, `a[key=mx:x]` (the element whose `key` is that value), and a final
 * `.length` on an array. A missing step resolves to null. DueOracleTest.kt implements the same grammar.
 */
export function resolvePath(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const seg of path.split(".")) {
    const m = /^([^[\]]*)((?:\[[^\]]*\])*)$/.exec(seg);
    if (!m) throw new Error(`bad path segment "${seg}" in ${path}`);
    const [, field, brackets] = m;
    if (field === "length" && Array.isArray(cur) && !brackets) return cur.length;
    if (field) cur = cur != null && typeof cur === "object" ? (cur as Record<string, unknown>)[field] ?? null : null;
    for (const b of brackets.match(/\[[^\]]*\]/g) ?? []) {
      const inner = b.slice(1, -1);
      if (!Array.isArray(cur)) return null;
      const eq = inner.indexOf("=");
      cur = eq < 0 ? cur[Number(inner)] ?? null
        : cur.find((x) => x != null && typeof x === "object" && String((x as Record<string, unknown>)[inner.slice(0, eq)]) === inner.slice(eq + 1)) ?? null;
    }
  }
  return cur ?? null;
}

test("oracle: the file is hand-written for this algorithm version and covers 09 §3 and 12 §4", () => {
  assert.equal(oracle.algoVersion, ALGO_VERSION, "a rule change needs the oracle re-derived from the spec, by hand");
  assert.ok(oracle.cases.length >= 10);
  const specs = oracle.cases.map((c) => c.spec).join(" ");
  for (const s of ["§3.1", "§3.2", "§3.3", "§3.5", "§3.6", "12 §4"]) assert.ok(specs.includes(s), `${s} has an oracle case`);
});

test("oracle: the path grammar", () => {
  const body = { items: [{ key: "mx:a", n: 1 }, { key: "mx:b", n: 2 }], e: [[0, 17]] };
  assert.equal(resolvePath(body, "items[key=mx:b].n"), 2);
  assert.equal(resolvePath(body, "items[1].key"), "mx:b");
  assert.equal(resolvePath(body, "items.length"), 2);
  assert.equal(resolvePath(body, "e[0][1]"), 17);
  assert.equal(resolvePath(body, "items[key=mx:z].n"), null);
  assert.equal(resolvePath(body, "nope.deeper"), null);
});

for (const c of oracle.cases) {
  test(`oracle: ${c.name}`, () => {
    const body = computeStatus(c.input, c.today);
    const wrong = Object.entries(c.expect)
      .map(([path, want]) => ({ path, want, got: resolvePath(body, path) }))
      .filter(({ want, got }) => JSON.stringify(want) !== JSON.stringify(got));
    assert.deepEqual(wrong, [], `${c.spec}: ${wrong.map((w) => `${w.path} = ${JSON.stringify(w.got)}, spec says ${JSON.stringify(w.want)}`).join("; ")}`);
  });
}
