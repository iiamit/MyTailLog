import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { StatusMark, TrustMark } from "../src/ui/Marks";
import baseline from "../e2e/a11y-baseline.json";

// WEB-17 / 11 §8: forced colours and increased contrast. The browser check is e2e/v2-a11y.spec.ts (axe, forced) and
// e2e/v2-colour.spec.ts (each mark visible under forced colours); this pins the CSS those runs rely on.

const css = readFileSync(fileURLToPath(new URL("../src/ui/v2.css", import.meta.url)), "utf8");
const block = (query: string) => {
  const start = css.indexOf(`@media (${query})`);
  assert.ok(start >= 0, `v2.css has a @media (${query}) block`);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error("unbalanced block");
};

test("marks carry the data attributes the contrast rules select on", () => {
  const html = renderToStaticMarkup(
    createElement("div", null,
      createElement(StatusMark, { kind: "current" }),
      createElement(StatusMark, { kind: "overdue" }),
      createElement(StatusMark, { kind: "no_record" }),
      createElement(TrustMark, { level: "signed" }),
    ),
  );
  for (const a of ['data-mark="current"', 'data-mark="overdue"', 'data-mark="no_record"', 'data-mark-word="overdue"', 'data-trust="signed"']) {
    assert.ok(html.includes(a), a);
  }
});

test("forced colours: filled marks are drawn in CanvasText, not left to a background that is forced away", () => {
  const forced = block("forced-colors: active");
  for (const sel of ['[data-mark="current"]', '[data-mark="overdue"]', '[data-trust="confirmed"]', '[data-trust="signed"]']) {
    assert.ok(forced.includes(sel), sel);
  }
  assert.match(forced, /forced-color-adjust: none;[^}]*background-color: CanvasText !important;/);
  // The cover and the mat use system colours explicitly (the two baseline entries this replaced).
  assert.match(forced, /\.rail,\s*\[data-ui="v2"\] \.bg-mat,/);
  assert.match(forced, /background-color: Canvas;\s*color: CanvasText;/);
  // Maps keep their dash patterns: only the stroke colour changes.
  assert.match(forced, /svg \[stroke\][^{]*\{\s*stroke: CanvasText;/);
  assert.doesNotMatch(forced, /stroke-dasharray/);
});

test("increased contrast: ink-3 steps to ink-2, rules step up, focus rings are 3px, no-record gets a ?", () => {
  const more = block("prefers-contrast: more");
  assert.match(more, /--color-ink-3: var\(--color-ink-2\)/);
  assert.match(more, /--color-rule: var\(--color-rule-2\)/);
  assert.match(more, /outline-width: 3px/);
  assert.match(more, /\[data-mark="no_record"\]::after\s*\{[^}]*content: "\?"/);
});

test("the axe baseline no longer excuses forced-colour contrast in the rail or the mat", () => {
  const forcedContrast = (baseline as { entries: { scheme: string; rule: string }[] }).entries.filter(
    (e) => e.scheme === "forced" && e.rule === "color-contrast",
  );
  assert.deepEqual(forcedContrast, []);
});

test("the selected Status filter chip keeps its own StatusMark visible (no ink fill under an ink dot)", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/ui/StatusSpread.tsx", import.meta.url)), "utf8");
  const chip = /filter === f \? "(border[^"]*)"/.exec(src)?.[1];
  assert.ok(chip, "selected chip classes");
  assert.doesNotMatch(chip!, /\bbg-ink\b/);
  assert.match(chip!, /\bborder-2\b/);
});
