// PEN-08: every module that imports the RLS-bypassing service client is listed in SECURITY.md and allowlisted in
// .semgrep/service-role.yml, and neither list names a file that no longer imports it. Semgrep (CI) fails on a new
// unlisted import; this test keeps the human-readable list and the rule in step with the code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const read = (p) => readFileSync(join(repo, p), "utf8");
// An import, a dynamic import or require, or a re-export (which would hand the client on to unlisted importers).
const IMPORT_RE = /(^\s*(?:import|export)\s+(?!type\s)[^;]*?from\s+["'][^"']*supabase\/service["'])|((?:require|import)\(\s*["'][^"']*supabase\/service["']\s*\))/m;

function walk(dir) {
  const out = [];
  for (const name of readdirSync(join(repo, dir))) {
    const p = `${dir}/${name}`;
    if (statSync(join(repo, p)).isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

const importers = [...walk("apps/web/src"), ...walk("apps/web/scripts")]
  .filter((p) => p !== "apps/web/src/lib/supabase/service.ts")
  .filter((p) => IMPORT_RE.test(read(p)))
  .sort();

const documented = [...read("SECURITY.md").matchAll(/^\| `(apps\/web\/[^`]+)` \|/gm)].map((m) => m[1]).sort();

const rule = read(".semgrep/service-role.yml");
const excludes = [...rule.slice(rule.indexOf("exclude:"), rule.indexOf("pattern-either:")).matchAll(/^\s+- "\/(apps\/web\/[^"]+)"$/gm)].map((m) => m[1]).filter((p) => p !== "apps/web/src/lib/supabase/service.ts");
const globRe = (g) => new RegExp(`^${g.replace(/[.+^${}|\\]/g, "\\$&").replace(/\?/g, ".")}$`);

test("the code has service-client importers to check (the scan works)", () => {
  assert.ok(importers.length > 30, `found only ${importers.length}`);
  assert.ok(importers.includes("apps/web/src/lib/recordRoom.ts"));
  assert.ok(importers.includes("apps/web/src/lib/writes/compliance.ts"), "dynamic import() counts");
});

test("SECURITY.md lists exactly the modules that import the service client", () => {
  assert.deepEqual(importers.filter((p) => !documented.includes(p)), [], "add these to SECURITY.md (Paths that bypass row-level security)");
  assert.deepEqual(documented.filter((p) => !importers.includes(p)), [], "these no longer import the service client: drop them from SECURITY.md");
});

test("the Semgrep allowlist matches the same modules, one entry each", () => {
  for (const p of importers) {
    const hits = excludes.filter((g) => globRe(g).test(p));
    assert.equal(hits.length, 1, `${p} must match exactly one exclude in .semgrep/service-role.yml (got ${hits.length})`);
  }
  for (const g of excludes) {
    assert.ok(importers.some((p) => globRe(g).test(p)), `.semgrep/service-role.yml allowlists ${g}, which imports nothing from the service client`);
  }
});

test("the rule scans the app and its seeded fixture, and CI runs the fixture test", () => {
  assert.match(rule, /- "\/apps\/web\/src\/"/);
  assert.match(rule, /- "\/\.semgrep\/"/);
  const fixture = read(".semgrep/service-role.ts");
  assert.ok((fixture.match(/ruleid: service-role-import-not-allowlisted/g) ?? []).length >= 4);
  assert.match(fixture, /ruleid: service-role-import-not-allowlisted\r?\nexport \{[^}]*\} from "@\/lib\/supabase\/service"/, "the fixture seeds a re-export");
  assert.ok(rule.includes(String.raw`pattern-regex: (?m)^\s*export\s+`), "the rule matches re-exports");
  assert.ok(IMPORT_RE.test('export * from "@/lib/supabase/service";'), "the drift check counts re-exports as importers");
  assert.match(read(".github/workflows/semgrep.yml"), /semgrep --test --disable-version-check --config \.semgrep\/service-role\.yml \.semgrep\/service-role\.ts/);
});

