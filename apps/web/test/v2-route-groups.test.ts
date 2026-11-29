import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// WEB-01: the two designs are separate route groups with their own root layouts, so the new design never renders the
// current design's chrome, fonts, dark class or theme-color, and has its own shell states (03 §16).

const app = fileURLToPath(new URL("../src/app/", import.meta.url));
const read = (p: string) => readFileSync(join(app, p), "utf8");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

test("two root layouts: (v1) and (v2) each bring their own <html>, and there is no shared root layout", () => {
  assert.equal(existsSync(join(app, "layout.tsx")), false, "a shared app/layout.tsx would wrap the new design in v1 chrome");
  assert.match(read("(v1)/layout.tsx"), /<html\b/);
  assert.match(read("(v2)/layout.tsx"), /<html\b/);
  // Unmatched URLs need their own document once no single root layout exists.
  assert.match(read("global-not-found.tsx"), /<html\b/);
  assert.match(readFileSync(new URL("../next.config.mjs", import.meta.url), "utf8"), /globalNotFound:\s*true/);
});

test("the new design's root layout loads only the D voices: no v1 fonts, header, announcement, dark class or fixed theme-color", () => {
  const layout = read("(v2)/layout.tsx");
  for (const v1 of ["SpaceGrotesk", "InstrumentSans", "JetBrainsMono", "AppHeader", "Announcement"]) {
    assert.equal(layout.includes(v1), false, `(v2)/layout.tsx mentions ${v1}`);
  }
  // theme-color follows the binder's leaf for the owner's theme (WEB-23), never v1's fixed cockpit colour.
  assert.doesNotMatch(layout, /themeColor:\s*["'`]#/, "a fixed theme-color");
  if (layout.includes("themeColor")) assert.match(layout, /themeColor:\s*themeColorFor\(/);
  assert.doesNotMatch(layout, /className=\{?[`"][^`"]*\bdark\b/, "no dark class on the new design's <html>");
  assert.match(layout, /fontsV2/);

  for (const file of walk(join(app, "(v2)"))) {
    const src = readFileSync(file, "utf8");
    assert.doesNotMatch(src, /@\/components\/(AppHeader|Announcement)\b/, `${file} imports v1 chrome`);
    assert.doesNotMatch(src, /fonts\/(SpaceGrotesk|InstrumentSans|JetBrainsMono)/, `${file} loads a v1 font`);
  }
});

test('"Skip to the board" is the first thing in the new design\'s document, before any screen', () => {
  const layout = read("(v2)/layout.tsx");
  const skip = layout.indexOf("Skip to the board", layout.indexOf("<body"));
  assert.ok(skip > 0);
  assert.ok(skip < layout.indexOf("{children}"), "the skip link must come before the screen in the focus order");
  assert.match(layout.slice(layout.indexOf("<body"), skip), /^<body>\s*<div className="v2-root">\s*<a\b/m);
});

test("shell states: not-found in the new design and inside the binder, an error boundary per section, loading screens", () => {
  for (const p of [
    "(v2)/v2/not-found.tsx",
    "(v2)/v2/error.tsx",
    "(v2)/v2/aircraft/[id]/not-found.tsx",
    "(v2)/v2/aircraft/[id]/error.tsx",
    "(v2)/v2/aircraft/[id]/loading.tsx",
    "(v2)/v2/hangar/loading.tsx",
    "(v2)/v2/account/loading.tsx",
    "(v2)/v2/aircraft/new/loading.tsx",
  ]) {
    assert.ok(existsSync(join(app, p)), `missing ${p}`);
  }
  const sections = join(app, "(v2)/v2/aircraft/[id]");
  // Section folders only: the [...missing] catch-all just calls notFound().
  const folders = readdirSync(sections).filter((n) => statSync(join(sections, n)).isDirectory() && !n.startsWith("["));
  assert.ok(folders.length >= 10);
  for (const folder of folders) {
    assert.ok(existsSync(join(sections, folder, "error.tsx")), `section ${folder} has no error.tsx`);
  }
  assert.match(read("(v2)/v2/not-found.tsx"), /NotFoundBoard/);
  assert.match(read("(v2)/v2/aircraft/[id]/loading.tsx"), /LoadingBoard/);
  // React can keep a fallback up for a moment after the page streams in: the skeleton must not add a second main
  // landmark or rail while it does.
  const states = readFileSync(new URL("../src/ui/ShellStates.tsx", import.meta.url), "utf8");
  const loading = states.slice(states.indexOf("export function LoadingBoard"));
  assert.doesNotMatch(loading, /<main|<aside|className="rail/);
});

test("the OfflineStrip is mounted in the new design: the watcher in the root layout, the strip on every board", () => {
  assert.match(read("(v2)/layout.tsx"), /<OfflineWatch\s*\/>/);
  assert.match(readFileSync(new URL("../src/ui/Board.tsx", import.meta.url), "utf8"), /<OfflineStrip\s*\/>/);
  const strip = readFileSync(new URL("../src/ui/OfflineStrip.tsx", import.meta.url), "utf8");
  assert.match(strip, /OFFLINE_REASON/, "the strip shows the shared offline reason (lib/v2/offline.ts)");
  // Always mounted, so it must not add an empty role="status" next to each screen's own status messages.
  assert.match(strip, /<div aria-live="polite" className="offline-strip">/);
  assert.doesNotMatch(strip, /role="status" className="offline-strip"/);
});
