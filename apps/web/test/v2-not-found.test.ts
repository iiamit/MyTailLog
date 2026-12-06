import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { v1ToV2, v2IndexRedirect, v2Rewrite } from "../src/lib/uiV2";

// WEB-01 / M4 gate: a new-design user's mistyped or stale address inside an aircraft (or under the hangar or account)
// renders the new design's Not found, never the public site's 404. Addresses the current design still serves keep
// rendering it.

const APP = fileURLToPath(new URL("../src/app/", import.meta.url));

/** Every page.tsx under a folder, as its route relative to that folder. */
function pages(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name === "page.tsx") out.push(relative(root, dir).split(sep).join("/"));
    }
  };
  walk(root);
  return out;
}

/** A sample address for a v1 route: [entryId] becomes "entryId-1". */
const sample = (route: string) => `/aircraft/a1${route ? `/${route}` : ""}`.replace(/\[([^\].]+)\]/g, (_, n: string) => `${n}-1`);

/** The new design's own pages under /v2/aircraft/[id], as matchers (catch-alls excluded: they are the Not found). */
const v2Pages = pages(join(APP, "(v2)/v2/aircraft/[id]"))
  .filter((r) => !r.includes("[..."))
  .map((r) => new RegExp(`^/v2/aircraft/[^/]+${r ? `/${r.replace(/\[[^\]]+\]/g, "[^/]+")}` : ""}$`));

test("every page the current design serves under an aircraft still reaches it (or its design-specific move)", () => {
  const v1 = pages(join(APP, "(v1)/aircraft/[id]"));
  assert.ok(v1.length > 20, "the v1 aircraft tree is found");
  for (const route of v1) {
    const path = sample(route);
    if (v1ToV2(path, new URLSearchParams())) continue; // moved to its new home first
    const target = v2Rewrite(path);
    if (target === null) continue; // v1 renders it
    assert.ok(v2Pages.some((re) => re.test(target)), `${path} is v1's but would be sent to the new design's Not found (${target})`);
  }
});

test("an address neither design serves goes to the new design, which draws its Not found", () => {
  for (const path of ["/aircraft/a1/statsu", "/aircraft/a1/status/nope", "/aircraft/a1/logbooks/entries/e1/extra", "/aircraft/a1/hours/x/y"]) {
    const target = v2Rewrite(path);
    assert.equal(target, `/v2${path}`, path);
    assert.ok(!v2Pages.some((re) => re.test(target!)), `${path} has no new-design page, so the catch-all answers`);
  }
  assert.equal(v2Rewrite("/aircraft/a1/statsu/"), "/v2/aircraft/a1/statsu");
  assert.equal(v2Rewrite("/account/nope"), "/v2/account/nope");
  assert.equal(v2Rewrite("/hangar/nope"), "/v2/hangar/nope");
  // Still the current design's: its own pages, and everything outside the signed-in trees.
  assert.equal(v2Rewrite("/aircraft/a1/meters"), null);
  assert.equal(v2Rewrite("/aircraft/a1/import"), null);
  assert.equal(v2Rewrite("/aircraft/a1/pages/p1/review"), null);
  assert.equal(v2Rewrite("/aircraft/enroll"), null);
  assert.equal(v2Rewrite("/aircraft/enroll/x"), null);
  assert.equal(v2Rewrite("/no-such-page"), null);
  assert.equal(v2Rewrite("/account-deletion"), null);
});

test("the catch-alls exist and answer with notFound()", () => {
  for (const file of ["(v2)/v2/aircraft/[id]/[...missing]/page.tsx", "(v2)/v2/[...missing]/page.tsx"]) {
    const path = join(APP, file);
    assert.ok(existsSync(path), file);
    assert.match(readFileSync(path, "utf8"), /notFound\(\)/, file);
  }
  // The binder's Not found (with the rail and "Go to {tail}") is the closest boundary for the aircraft catch-all.
  assert.ok(existsSync(join(APP, "(v2)/v2/aircraft/[id]/not-found.tsx")));
});

test("index addresses redirect in the proxy (a real 307), not inside a streamed page", () => {
  assert.equal(v2IndexRedirect("/account"), "/account/settings");
  assert.equal(v2IndexRedirect("/account/"), "/account/settings");
  assert.equal(v2IndexRedirect("/account/settings"), null);
  assert.equal(v2IndexRedirect("/aircraft/a1"), "/aircraft/a1/status");
  assert.equal(v2IndexRedirect("/aircraft/a1/"), "/aircraft/a1/status");
  assert.equal(v2IndexRedirect("/aircraft/a1/logbooks"), "/aircraft/a1/logbooks/map");
  assert.equal(v2IndexRedirect("/aircraft/a1/maintenance/"), "/aircraft/a1/maintenance/items");
  assert.equal(v2IndexRedirect("/aircraft/a1/status"), null);
  assert.equal(v2IndexRedirect("/aircraft/a1/logbooks/map"), null);
  assert.equal(v2IndexRedirect("/aircraft/new"), null);
  assert.equal(v2IndexRedirect("/aircraft/enroll"), null);
  assert.match(readFileSync(join(APP, "../lib/supabase/middleware.ts"), "utf8"), /v2IndexRedirect\(pathname\)[\s\S]{0,120}redirectTo/);
});
