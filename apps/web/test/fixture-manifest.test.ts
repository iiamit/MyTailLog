// The rule manifest (TST-07): packages/shared/fixtures/manifest.json maps every rule of 09 §3 and the phones'
// offline subset §3.12 to the fixtures (or, for server-only rules, the tests) that cover it. DueFixturesTest.kt checks
// the same file on the Android host and the iOS simulator, so a rule cannot lose its cases on either side unnoticed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const DIR = new URL("../../../packages/shared/fixtures/", import.meta.url);
const ROOT = new URL("../../../", import.meta.url);
type Ref = { file: string; match?: string; min: number };
type Rule = { id: string; title: string; offline: boolean; fixtures: Ref[]; tests?: string[] };
const manifest = JSON.parse(readFileSync(new URL("manifest.json", DIR), "utf8")) as { rules: Rule[] };

const casesOf = (file: string): { name: string; spec?: string }[] => {
  const raw = readFileSync(new URL(file, DIR));
  return JSON.parse((file.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8")).cases;
};

test("manifest: every rule of 09 §3.1 to §3.11 and every item of §3.12 is listed once", () => {
  const ids = manifest.rules.map((r) => r.id);
  const want = ["3.1", "3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9", "3.10", "3.11", ...[1, 2, 3, 4, 5, 6, 7].map((n) => `3.12.${n}`)];
  assert.deepEqual(ids, want);
});

test("manifest: each listed fixture exists and holds enough matching cases", () => {
  const short: string[] = [];
  for (const r of manifest.rules) {
    for (const ref of r.fixtures) {
      assert.ok(existsSync(new URL(ref.file, DIR)), `${r.id}: ${ref.file} is missing`);
      const n = casesOf(ref.file).filter((c) => !ref.match || c.name.includes(ref.match) || (c.spec ?? "").includes(ref.match)).length;
      if (n < ref.min) short.push(`${r.id} ${ref.file}${ref.match ? ` "${ref.match}"` : ""}: ${n} < ${ref.min}`);
    }
  }
  assert.deepEqual(short, []);
});

test("manifest: phone rules have fixtures, server rules have tests", () => {
  for (const r of manifest.rules) {
    if (r.offline) assert.ok(r.fixtures.length > 0, `${r.id} is mirrored offline (09 §3.12) and needs a fixture`);
    if (!r.fixtures.length) {
      assert.ok(r.tests?.length, `${r.id} has neither fixtures nor tests`);
      for (const t of r.tests!) assert.ok(existsSync(new URL(t, ROOT)), `${r.id}: ${t} is missing`);
    }
  }
  // 09 §3.12 names these files for the phones' offline subset.
  const offlineFiles = new Set(manifest.rules.filter((r) => r.id.startsWith("3.12.")).flatMap((r) => r.fixtures.map((f) => f.file)));
  for (const f of ["due-calendar.json", "due-hours.json", "status-thresholds.json", "projection.json", "plan-date.json", "visit-risk.json", "map-grouping.json"])
    assert.ok(offlineFiles.has(f), `09 §3.12 lists ${f}`);
});
