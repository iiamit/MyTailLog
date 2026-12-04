import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { LEAF_COLOR, themeColorFor } from "../src/lib/uiV2";
import { roomDocumentTitle } from "../src/lib/share/roomView";

// WEB-23: the small defects listed for WEB-23, each pinned so it cannot come back.

const src = (p: string) => readFileSync(join(__dirname, "..", "src", p), "utf8");

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(tsx?|css)$/.test(name)) out.push(p);
  }
  return out;
}

test("Status links reminders to the account settings anchor, not the v1 profile (B6)", () => {
  const status = src("app/(v2)/v2/aircraft/[id]/status/page.tsx");
  assert.match(status, /\/account\/settings#reminders/);
  assert.doesNotMatch(status, /\/profile#reminders/);
});

test("role lookups match the lower-cased email exactly instead of ilike wildcards (B7)", () => {
  for (const p of ["app/(v2)/v2/account/data/page.tsx", "app/(v2)/v2/hangar/page.tsx"]) {
    const s = src(p);
    assert.doesNotMatch(s, /ilike\("invited_email"/, p);
    assert.match(s, /\.eq\("invited_email"/, p);
  }
  assert.match(src("app/(v2)/v2/account/data/page.tsx"), /toLowerCase\(\)/);
});

test("ui components carry no literal hex colours: every colour is a token that follows dark mode (B12)", () => {
  const offenders = files(join(__dirname, "..", "src", "ui"))
    .filter((p) => !p.endsWith("tokens.css"))
    .flatMap((p) => {
      const hits = readFileSync(p, "utf8").match(/(?:border|bg|text|fill|stroke|ring)-\[#[0-9a-fA-F]{3,8}\]/g) ?? [];
      return hits.map((h) => `${p}: ${h}`);
    });
  assert.deepEqual(offenders, []);
});

test("sign-in defaults to the hangar when no next is given (B13, 03 §9.1)", () => {
  const login = src("app/(v1)/login/page.tsx");
  assert.doesNotMatch(login, /"\/dashboard"/);
  assert.match(login, /safeNext\(new URLSearchParams\(window.location.search\).get\("next"\), "\/hangar"\)/);
  const callback = src("app/(v1)/auth/callback/route.ts");
  assert.doesNotMatch(callback, /"\/dashboard"/);
  assert.match(callback, /safeNext\(searchParams\.get\("next"\), "\/hangar"\)/);
});

test("the record room title names the tail and the owner (03 §16)", () => {
  assert.equal(roomDocumentTitle("N734DM", "Dana Reyes"), "N734DM, records shared by Dana Reyes");
  assert.equal(roomDocumentTitle("N734DM", "  "), "N734DM, records shared by the owner");
  assert.equal(roomDocumentTitle(null, "Dana"), "Shared aircraft records · MyTailLog");
  assert.match(src("app/(v1)/r/[token]/page.tsx"), /generateMetadata[\s\S]*roomDocumentTitle/);
});

test("theme-color follows the binder's theme instead of v1's fixed cockpit colour", () => {
  assert.equal(themeColorFor("light"), LEAF_COLOR.light);
  assert.equal(themeColorFor("dark"), LEAF_COLOR.dark);
  assert.deepEqual(themeColorFor("system"), [
    { media: "(prefers-color-scheme: light)", color: LEAF_COLOR.light },
    { media: "(prefers-color-scheme: dark)", color: LEAF_COLOR.dark },
  ]);
  const tokens = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "packages", "shared", "tokens", "tokens.json"), "utf8"));
  const leaf = JSON.stringify(tokens).match(/"leaf":\{"\$type":"color","\$value":"(#[0-9a-f]+)","\$extensions":\{"com\.mytaillog\.dark":"(#[0-9a-f]+)"/);
  assert.ok(leaf, "color.leaf in tokens.json");
  assert.deepEqual([leaf![1], leaf![2]], [LEAF_COLOR.light, LEAF_COLOR.dark]);
  const layout = src("app/(v2)/layout.tsx");
  assert.match(layout, /generateViewport[\s\S]*themeColorFor/);
  assert.doesNotMatch(layout, /#0a0d13/);
});
