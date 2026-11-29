import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// WEB-09: the D voices ship as Latin-subset WOFF2, and only the UI face is preloaded. Before this change a v2 page
// fetched LibreFranklin.ttf (187,436 B) and Literata.ttf (955,132 B), both preloaded: 1,142,568 B of fonts.

const app = fileURLToPath(new URL("../src/app/", import.meta.url));
const fontsV2 = readFileSync(join(app, "fontsV2.ts"), "utf8");

type Face = { name: string; src: string; preload: boolean; bytes: number };

function faces(): Face[] {
  return [...fontsV2.matchAll(/export const (\w+) = localFont\(\{([\s\S]*?)\}\);/g)].map(([, name, body]) => {
    const src = /src:\s*"([^"]+)"/.exec(body)?.[1] ?? "";
    // next/font/local preloads unless told otherwise.
    const preload = !/preload:\s*false/.test(body);
    return { name, src, preload, bytes: statSync(join(app, src)).size };
  });
}

test("both D voices load as WOFF2 files", () => {
  const all = faces();
  assert.deepEqual(all.map((f) => f.name).sort(), ["franklin", "literata"]);
  for (const f of all) {
    assert.match(f.src, /\.woff2$/, `${f.name} should be a .woff2 file`);
    const magic = readFileSync(join(app, f.src)).subarray(0, 4).toString("latin1");
    assert.equal(magic, "wOF2", `${f.src} is not a WOFF2 file`);
  }
});

test("only the UI face (Libre Franklin) is preloaded", () => {
  const all = faces();
  assert.deepEqual(all.filter((f) => f.preload).map((f) => f.name), ["franklin"]);
});

test("font bytes on a v2 page stay under budget", () => {
  const all = faces();
  const preloaded = all.filter((f) => f.preload).reduce((n, f) => n + f.bytes, 0);
  const total = all.reduce((n, f) => n + f.bytes, 0);
  // Measured on this change: Franklin 30,844 B + Literata 80,292 B = 111,136 B (was 1,142,568 B).
  assert.ok(preloaded <= 48_000, `preloaded fonts are ${preloaded} B`);
  assert.ok(total <= 160_000, `all v2 fonts are ${total} B`);
});

test("the public pages' @font-face rules and the mechanic link use the same WOFF2 cuts", () => {
  const css = readFileSync(join(app, "globals.css"), "utf8");
  assert.doesNotMatch(css, /fonts\/(LibreFranklin|Literata)\.ttf/);
  assert.match(css, /LibreFranklin-latin\.woff2'\) format\('woff2'\)/);
  assert.match(css, /Literata-latin\.woff2'\) format\('woff2'\)/);
  const mechanic = readFileSync(join(app, "(v1)/m/layout.tsx"), "utf8");
  assert.match(mechanic, /@\/app\/fontsV2/);
  assert.doesNotMatch(mechanic, /\.ttf"/);
});
