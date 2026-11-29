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

// A tiny cascade for the forced-colours SVG fill rules: enough selector syntax (tag, :is(tags), [attr], [attr="v"],
// [attr*="v"], :not([attr...])) to tell which fill wins for a map shape, by specificity then source order.
type El = { tag: string; attrs: Record<string, string> };
type Spec = [number, number, number];
const add = (a: Spec, b: Spec): Spec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const cmp = (a: Spec, b: Spec) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
function attrMatch(el: El, body: string): boolean {
  const m = /^([\w-]+)(?:(\*?=)"([^"]*)")?$/.exec(body);
  assert.ok(m, `attribute selector ${body}`);
  const v = el.attrs[m[1]];
  if (v === undefined) return false;
  if (!m[2]) return true;
  return m[2] === "=" ? v === m[3] : v.includes(m[3]);
}
/** Matches one compound (the part after `svg `) against the element; returns its specificity or null. */
function compound(el: El, sel: string): Spec | null {
  let spec: Spec = [0, 0, 0];
  let i = 0;
  while (i < sel.length) {
    const rest = sel.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^:is\(([^)]*)\)/.exec(rest))) {
      const tags = m[1].split(",").map((t) => t.trim());
      if (!tags.includes(el.tag)) return null;
      spec = add(spec, [0, 0, 1]);
    } else if ((m = /^:not\(\[([^\]]*)\]\)/.exec(rest))) {
      if (attrMatch(el, m[1])) return null;
      spec = add(spec, [0, 1, 0]);
    } else if ((m = /^\[([^\]]*)\]/.exec(rest))) {
      if (!attrMatch(el, m[1])) return null;
      spec = add(spec, [0, 1, 0]);
    } else if ((m = /^[a-z]+/.exec(rest))) {
      if (m[0] !== el.tag) return null;
      spec = add(spec, [0, 0, 1]);
    } else throw new Error(`unparsed selector part: ${rest}`);
    i += m[0].length;
  }
  return spec;
}
function forcedFill(el: El): string | null {
  const forced = block("forced-colors: active").replace(/\/\*[\s\S]*?\*\//g, "");
  let best: { spec: Spec; fill: string } | null = null;
  for (const [, sels, body] of forced.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const fill = /(?:^|[;\s])fill:\s*([^;]+);/.exec(body)?.[1].trim();
    if (!fill) continue;
    for (const raw of sels.split(/,(?![^(]*\))/).map((s) => s.trim())) {
      const m = /^\[data-ui="v2"\] svg (.+)$/.exec(raw);
      if (!m) continue;
      const c = compound(el, m[1]);
      if (!c) continue;
      const spec = add(c, [0, 1, 1]);
      if (!best || cmp(spec, best.spec) >= 0) best = { spec, fill };
    }
  }
  return best?.fill ?? null;
}

test("forced colours: hollow map shapes stay hollow and solid ones stay solid (11 §8 marks keep their shapes)", () => {
  const leaf = "var(--color-leaf)";
  // RouteMap/StaticMap stops and current or due-soon rings are leaf-filled circles: hollow.
  assert.equal(forcedFill({ tag: "circle", attrs: { fill: leaf, stroke: "var(--color-ink)" } }), "Canvas");
  // The overdue ring is alarm-filled: solid.
  assert.equal(forcedFill({ tag: "circle", attrs: { fill: "var(--color-alarm)", stroke: "var(--color-alarm)" } }), "CanvasText");
  // Squawk diamonds are rotated rects: resolved (leaf) hollow, open (ink) solid.
  assert.equal(forcedFill({ tag: "rect", attrs: { transform: "rotate(45)", fill: leaf, stroke: "var(--color-ink)" } }), "Canvas");
  assert.equal(forcedFill({ tag: "rect", attrs: { transform: "rotate(45)", fill: "var(--color-ink)" } }), "CanvasText");
  // The selected gap band (leaf-2) and other plain rects are background.
  assert.equal(forcedFill({ tag: "rect", attrs: { fill: "var(--color-leaf-2)" } }), "Canvas");
  // Hit targets stay transparent.
  assert.equal(forcedFill({ tag: "circle", attrs: { fill: "transparent" } }), null);
});

test("increased contrast: rule takes the original rule-2 (not ink-2), and boards darken one step to the dark theme's fills", () => {
  const more = block("prefers-contrast: more").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...more.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.trim(), body }));
  const root = rules.find((r) => /^\[data-ui="v2"\][^ ]*$/.test(r.sel));
  const desc = rules.find((r) => /^\[data-ui="v2"\]\S* \*$/.test(r.sel));
  assert.ok(root && desc, "a root block and a descendant block");
  // Redefining rule-2 where rule reads it would resolve rule to ink-2 too.
  assert.match(root!.body, /--color-rule: var\(--color-rule-2\)/);
  assert.doesNotMatch(root!.body, /--color-rule-2:/);
  assert.match(desc!.body, /--color-rule-2: var\(--color-ink-2\)/);

  const tokens = readFileSync(fileURLToPath(new URL("../src/ui/tokens.css", import.meta.url)), "utf8");
  const darkStart = tokens.indexOf('[data-ui="v2"][data-theme="dark"]');
  const dark = tokens.slice(darkStart, tokens.indexOf("}", darkStart));
  for (const s of ["status", "books", "maint", "aircraft", "docs", "share", "setup"]) {
    const want = new RegExp(`--color-section-${s}: ([^;]+);`).exec(dark)?.[1];
    assert.ok(want, `dark theme has section ${s}`);
    assert.match(root!.body, new RegExp(`--color-section-${s}: ${want!.replace(/[()]/g, "\$&")};`), `${s} board darkens one step`);
  }
  const books2 = /--color-on-section-2-books: ([^;]+);/.exec(dark)![1];
  assert.ok(root!.body.includes(`--color-on-section-2-books: ${books2};`), "the books board's secondary text follows its darker fill");
});
