import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ENHANCE_FILTER, ZOOM_MAX, clampZoom, startsDrag, zoomStep } from "../src/ui/ScanViewer";

// WEB-18: the Status mat is the books' ScanViewer, with the entry lit, zoom to 6x, drag-pan and Enhance faded ink.

test("zoom goes from fit width to 600% in half steps and back", () => {
  let z = 1;
  for (let i = 0; i < 20; i++) z = zoomStep(z, "+");
  assert.equal(z, ZOOM_MAX);
  assert.equal(ZOOM_MAX, 6);
  assert.equal(zoomStep(6, "-"), 5.5);
  assert.equal(zoomStep(4, "0"), 1);
  assert.equal(zoomStep(1, "-"), 1);
  assert.equal(clampZoom(9.3), 6, "wheel and pinch are clamped too");
  assert.equal(clampZoom(0.4), 1);
});

test("Enhance faded ink raises contrast", () => {
  assert.match(ENHANCE_FILTER, /contrast\((1\.[5-9]|2)/);
});

test("the Status mat uses ScanViewer with the item's entry lit", () => {
  const spread = readFileSync(new URL("../src/ui/StatusSpread.tsx", import.meta.url), "utf8");
  assert.match(spread, /<ScanViewer key=\{ld\.pageId\} src=\{src\}[^>]*lit=\{lit \?\? null\}/);
  assert.doesNotMatch(spread, /target="_blank" rel="noopener" className=\{buttonClass\("on-mat", "s"\)\}>\s*Zoom/);
  const page = readFileSync(new URL("../src/app/(v2)/v2/aircraft/[id]/status/page.tsx", import.meta.url), "utf8");
  assert.match(page, /select\("id, field_boxes"\)/);
  const viewer = readFileSync(new URL("../src/ui/ScanViewer.tsx", import.meta.url), "utf8");
  assert.match(viewer, /addEventListener\("wheel", onWheel, \{ passive: false \}\)/);
  assert.match(viewer, /onPointerMove=\{onPointerMove\}/);
  assert.match(viewer, /Enhance faded ink/);
});

test("a press on a control inside the page is not captured for dragging", () => {
  const on = (hit: boolean) => ({ closest: () => (hit ? {} : null) });
  assert.equal(startsDrag(on(true)), false, "Try again stays clickable");
  assert.equal(startsDrag(on(false)), true);
  const viewer = readFileSync(new URL("../src/ui/ScanViewer.tsx", import.meta.url), "utf8");
  assert.match(viewer, /if \(!startsDrag\(e\.target as Element\)\) return;/);
  assert.match(viewer, /if \(scale > 1 \|\| pointers\.current\.size === 2\)[^\n]*setPointerCapture/);
});

test("only discrete zoom steps are announced, not every wheel tick", () => {
  const viewer = readFileSync(new URL("../src/ui/ScanViewer.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(viewer, /data-zoom-level aria-live/, "the visible readout is not a live region");
  assert.match(viewer, /data-zoom-announce aria-live="polite"/);
  const wheel = viewer.slice(viewer.indexOf("const onWheel"), viewer.indexOf('addEventListener("wheel"'));
  assert.doesNotMatch(wheel, /setAnnounced/);
});
