import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { v1ToV2, v2IndexRedirect, v2ToV1 } from "../src/lib/uiV2";
import { appLinkToWeb, hashRedirectTarget, legacyRoomAudience } from "../src/lib/legacyLinks";

// WEB-07: the redirect table of 03 §10 (server 308/307, client fragment redirects and app links), the way back for an
// owner on the current design who opens a new-design-only URL, and the rule that the two route trees never import
// each other.

const q = (s = "") => new URLSearchParams(s);

test("03 §10.1: account-level moves", () => {
  const rows: [string, string][] = [
    ["/dashboard", "/hangar"],
    ["/aircraft/enroll", "/aircraft/new"],
    ["/profile", "/account/settings"],
    ["/profile/credentials", "/account/settings#signing"],
  ];
  for (const [from, to] of rows) assert.equal(v1ToV2(from, q()), to, from);
  for (const kept of ["/login", "/auth/callback", "/help", "/whats-new", "/developers", "/r/tok"]) assert.equal(v1ToV2(kept, q()), null, kept);
});

test("03 §10.2: per-aircraft server moves", () => {
  const a = "/aircraft/a";
  const rows: [string, string, string][] = [
    ["start", "", `${a}/setup`],
    ["compliance", "", `${a}/maintenance/ads`],
    ["compliance/explore", "", `${a}/maintenance/ads/find`],
    ["squawks", "", `${a}/maintenance/squawks`],
    ["capture", "", `${a}/logbooks/add?capture=1`],
    ["upload", "", `${a}/logbooks/add`],
    ["pages", "", `${a}/logbooks/pages`],
    ["pages/p1/review", "", `${a}/logbooks/review/p1`],
    ["review", "", `${a}/logbooks/review`],
    ["entries/new", "corrects=e1", `${a}/logbooks/entries/new?corrects=e1`],
    ["entries/e1", "", `${a}/logbooks/entries/e1`],
    ["meters", "", `${a}/hours`],
    ["oil-analysis", "", `${a}/oil`],
    ["timeline", "", `${a}/logbooks/map`],
    ["timeline", "entry=e1", `${a}/logbooks/map?stop=e1`],
    ["import", "", "/account/data?aircraft=a#import"],
    ["export", "", "/account/data?aircraft=a#export"],
    ["duplicates", "", `${a}/maintenance/records-check`],
    ["audit", "", `${a}/maintenance/records-check`],
    ["annual", "", `${a}/maintenance/annual`],
    ["summary", "", `${a}/share/summary`],
    ["prebuy", "", `${a}/share/dossier`],
  ];
  for (const [from, search, to] of rows) assert.equal(v1ToV2(`${a}/${from}`, q(search)), to, from);
  for (const same of ["details", "status", "documents", "equipment", "weight-balance", "ask", "share"]) assert.equal(v1ToV2(`${a}/${same}`, q()), null, same);
  // The overview and /maintenance are index addresses: a 307 to their board.
  assert.equal(v2IndexRedirect(a), `${a}/status`);
  assert.equal(v2IndexRedirect(`${a}/maintenance`), `${a}/maintenance/items`);
});

test("03 §10.2: client fragment redirects", () => {
  assert.equal(hashRedirectTarget("maintenance-items", "a", "#item-m1"), "/aircraft/a/status/item/mx%3Am1");
  assert.equal(hashRedirectTarget("maintenance-ads", "a", "#item-ad1"), "/aircraft/a/maintenance/ads?ad=ad1");
  assert.equal(hashRedirectTarget("share", "a", "#delete-aircraft"), "/aircraft/a/details#delete");
  // Any other fragment, or a fragment on the wrong board, leaves the page alone.
  assert.equal(hashRedirectTarget("maintenance-items", "a", ""), null);
  assert.equal(hashRedirectTarget("maintenance-items", "a", "#delete-aircraft"), null);
  assert.equal(hashRedirectTarget("share", "a", "#item-1"), null);
  assert.equal(hashRedirectTarget("maintenance-ads", "a", "#item-<script>"), null);
  // /share?room=Buyer#record-room: a room that is not an id is an audience.
  assert.equal(legacyRoomAudience("Buyer"), "buyer");
  assert.equal(legacyRoomAudience("insurer"), "insurer");
  assert.equal(legacyRoomAudience("3f2a9c1e-0000-4000-8000-000000000001"), null);
  assert.equal(legacyRoomAudience("nonsense"), null);
  assert.equal(legacyRoomAudience(undefined), null);
});

test("03 §10.3: app links opened in a browser", () => {
  const a = "/aircraft/a1";
  const rows: [string, string, string][] = [
    ["aircraft/a1/status", "", `${a}/status`],
    ["aircraft/a1/status/item/mx%3Ai1", "", `${a}/status/item/mx%3Ai1`],
    ["aircraft/a1/status/plan", "date=2027-03-01", `${a}/status/plan?date=2027-03-01`],
    ["aircraft/a1/status/plan", "date=bad", `${a}/status/plan`],
    ["aircraft/a1/status/visit/3f2a9c1e-0000-4000-8000-000000000001", "", `${a}/status/plan?visit=3f2a9c1e-0000-4000-8000-000000000001`],
    ["aircraft/a1/status/visit/annual-2027", "", `${a}/status/plan?visit=sugg%3Aannual-2027`],
    ["aircraft/a1/books/map", "at=2020-06-15", `${a}/logbooks/map?from=2018-06&to=2022-06`],
    ["aircraft/a1/books/review", "batch=b1", `${a}/logbooks/review?batch=b1`],
    ["aircraft/a1/books/entry/e1", "", `${a}/logbooks/entries/e1`],
    ["aircraft/a1/maint/squawk/s1", "", `${a}/maintenance/squawks?squawk=s1`],
    ["aircraft/a1/share", "", `${a}/share`],
    ["aircraft/a1/something/else", "", `${a}/status`],
    ["settings", "", "/hangar"],
    ["", "", "/hangar"],
    ["aircraft/..%2Fevil/status", "", "/hangar"],
  ];
  for (const [path, search, to] of rows) assert.equal(appLinkToWeb(path, q(search)), to, path);
  // Every target is a same-site path.
  for (const [path, search] of rows) assert.match(appLinkToWeb(path, q(search)), /^\/(?!\/)/);
});

test("an owner on the current design never gets a 404 from a new-design URL", () => {
  const a = "/aircraft/a";
  const rows: [string, string, string | null][] = [
    ["/hangar", "", "/dashboard"],
    ["/account/settings", "", "/profile"],
    ["/account/whatever", "", "/dashboard"],
    [`${a}/setup`, "", `${a}/start`],
    [`${a}/costs`, "", a],
    [`${a}/engine-history`, "", `${a}/meters`],
    [`${a}/inbox`, "", `${a}/documents`],
    [`${a}/hours`, "", `${a}/meters`],
    [`${a}/oil`, "", `${a}/oil-analysis`],
    [`${a}/status/plan`, "date=2027-01-01", `${a}/status`],
    [`${a}/status/item/mx%3Ai1`, "", `${a}/maintenance#item-i1`],
    [`${a}/status/item/ad:x1`, "", `${a}/compliance#item-x1`],
    [`${a}/status/item/other`, "", `${a}/status`],
    [`${a}/logbooks`, "", `${a}/timeline`],
    [`${a}/logbooks/map`, "stop=e1", `${a}/timeline?entry=e1`],
    [`${a}/logbooks/list`, "", `${a}/timeline`],
    [`${a}/logbooks/pages`, "", `${a}/pages`],
    [`${a}/logbooks/add`, "capture=1", `${a}/capture`],
    [`${a}/logbooks/add`, "", `${a}/upload`],
    [`${a}/logbooks/review`, "", `${a}/review`],
    [`${a}/logbooks/review/p1`, "", `${a}/pages/p1/review`],
    [`${a}/logbooks/entries/new`, "corrects=e1", `${a}/entries/new?corrects=e1`],
    [`${a}/logbooks/entries/e1`, "", `${a}/entries/e1`],
    [`${a}/maintenance/items`, "", `${a}/maintenance`],
    [`${a}/maintenance/ads`, "", `${a}/compliance`],
    [`${a}/maintenance/ads/find`, "", `${a}/compliance/explore`],
    [`${a}/maintenance/squawks`, "", `${a}/squawks`],
    [`${a}/maintenance/annual/packet`, "", `${a}/annual`],
    [`${a}/maintenance/records-check`, "", `${a}/audit`],
    [`${a}/share/dossier`, "", `${a}/prebuy`],
    [`${a}/share/summary`, "", `${a}/summary`],
    [`${a}/not-a-page`, "", a],
    // Pages the current design serves at the same address are left alone.
    [`${a}/status`, "", null],
    [`${a}/maintenance`, "", null],
    [`${a}/share`, "", null],
    [`${a}/entries/e1`, "", null],
    [`${a}/pages/p1/review`, "", null],
    ["/aircraft/new/x", "", null],
    ["/login", "", null],
  ];
  for (const [from, search, to] of rows) assert.equal(v2ToV1(from, q(search)), to, from);
  // A mapped page is one the current design serves: it is not mapped again (no loop).
  for (const [from, , to] of rows) {
    if (to) assert.equal(v2ToV1(to.split(/[?#]/)[0], q()), null, `${from} → ${to} maps again`);
  }
});

const SRC = fileURLToPath(new URL("../src/app/", import.meta.url));
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

test("neither route tree imports the other (shared code lives in lib/ or components/)", () => {
  const offenders: string[] = [];
  for (const [tree, other] of [["(v1)", "(v2)"], ["(v2)", "(v1)"]] as const) {
    for (const f of files(join(SRC, tree))) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)) {
        if (m[1].includes(`/${other}/`) || m[1].startsWith(`@/app/${other}`)) offenders.push(`${relative(SRC, f)} → ${m[1]}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test("W-BOOKS-09 First read is a new-design page with a way back for the current design", async () => {
  const { v2Rewrite } = await import("../src/lib/uiV2");
  assert.equal(v2Rewrite("/aircraft/a/logbooks/first-read"), "/v2/aircraft/a/logbooks/first-read");
  assert.equal(v2ToV1("/aircraft/a/logbooks/first-read", q("book=engine")), "/aircraft/a/pages");
});
