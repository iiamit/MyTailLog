import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contrastPairs, contrastRatio, checkContrast } from "../../../packages/shared/scripts/build-tokens.mjs";

// TST-05 / 11 §13: every text/background pair the tokens declare meets 4.5:1 (text) or 3:1 (marks,
// control edges, focus rings), in light and dark. Known misses are listed in build-tokens.mjs with a reason.
const json = JSON.parse(readFileSync(new URL("../../../packages/shared/tokens/tokens.json", import.meta.url), "utf8"));

test("WCAG contrast maths matches known values", () => {
  assert.equal(contrastRatio([0, 0, 0, 1], [255, 255, 255, 1]).toFixed(1), "21.0");
  assert.equal(contrastRatio([21, 23, 27, 1], [255, 255, 255, 1]).toFixed(1), "17.9", "ink on leaf (01 §2 rounds it to 18.1)");
  assert.equal(contrastRatio([99, 105, 115, 1], [255, 255, 255, 1]).toFixed(1), "5.5", "ink-3 on leaf (01 §2)");
  // A translucent foreground is composited over its background first.
  assert.equal(contrastRatio([255, 255, 255, 0], [42, 61, 190, 1]).toFixed(1), "1.0");
});

test("every declared pair is checked in both themes", () => {
  const pairs = contrastPairs(json);
  assert.ok(pairs.length >= 60, `only ${pairs.length} pairs`);
  for (const theme of ["light", "dark"]) {
    for (const fg of ["color.ink-3", "color.alarm-text", "color.on-section.books", "color.control-border", "color.line.other"]) {
      assert.ok(pairs.some((p) => p.theme === theme && p.fg === fg), `${fg} (${theme}) is checked`);
    }
  }
});

test("token pairs meet 4.5:1 for text and 3:1 for marks (documented exceptions aside)", () => {
  const { failures, exceptionsUsed, staleExceptions } = checkContrast(json);
  assert.deepEqual(failures.map((f) => `${f.theme} ${f.fg} on ${f.bg}: ${f.ratio.toFixed(2)} < ${f.min}`), []);
  assert.deepEqual(staleExceptions, [], "an exception that now passes should be removed");
  for (const e of exceptionsUsed) assert.ok(e.reason.length > 20, `${e.fg} exception has a reason`);
});

test("a seeded low-contrast token fails the check", () => {
  const seeded = structuredClone(json);
  seeded.color["ink-3"].$value = "#b0b4ba"; // about 2.1:1 on white
  const { failures } = checkContrast(seeded);
  assert.ok(failures.some((f) => f.theme === "light" && f.fg === "color.ink-3" && f.bg === "color.leaf"), "ink-3 on leaf fails");
});

test("the Other logbook ink passes 4.5:1 on the leaf in light without an exception (01 §4)", async () => {
  const { CONTRAST_EXCEPTIONS } = await import("../../../packages/shared/scripts/build-tokens.mjs");
  assert.ok(!("light color.line.other on color.leaf" in CONTRAST_EXCEPTIONS));
  const hex = json.color.line.other.$value;
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  assert.ok(contrastRatio([...rgb, 1], [255, 255, 255, 1]) >= 4.5, `${hex} on #ffffff`);
});

test("the Other logbook ink also passes 4.5:1 on the leaf well (leaf-2), where map labels can sit", async () => {
  const { CONTRAST_EXCEPTIONS } = await import("../../../packages/shared/scripts/build-tokens.mjs");
  assert.ok(contrastPairs(json).some((p) => p.theme === "light" && p.fg === "color.line.other" && p.bg === "color.leaf-2"), "the pair is checked");
  assert.ok(!("light color.line.other on color.leaf-2" in CONTRAST_EXCEPTIONS));
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const other = json.color.line.other.$value;
  assert.ok(contrastRatio([...rgb(other), 1], [...rgb(json.color["leaf-2"].$value), 1]) >= 4.5, `${other} on leaf-2`);
});
