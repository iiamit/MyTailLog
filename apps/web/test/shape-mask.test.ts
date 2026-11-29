import { test } from "node:test";
import assert from "node:assert/strict";
import { sameShape, sameShapePairs, shapeMask, shapeOf, type Gray } from "../e2e/shape-mask";

// TST-08 / 00 §3.6: the grayscale check in v2-colour.spec.ts must fail when status rests on colour alone.
// These rasters stand in for grayscale screenshots of StatusMark (src/ui/Marks.tsx), antialiased by 4x4
// supersampling and placed at fractional offsets the way browser layout can place them.

type Paint = (x: number, y: number) => number | null; // grey level at a point, or null for background

function raster(size: number, background: number, paint: Paint, offset = 0, pad = 0): Gray {
  const n = size + 2 * pad;
  const data = new Uint8Array(n * n);
  const ss = 4;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let sum = 0;
      for (let j = 0; j < ss; j++) {
        for (let i = 0; i < ss; i++) sum += paint(x + (i + 0.5) / ss - pad - offset, y + (j + 0.5) / ss - pad - offset) ?? background;
      }
      data[y * n + x] = Math.round(sum / (ss * ss));
    }
  }
  return { data, width: n, height: n };
}

const r = (size: number, x: number, y: number) => Math.hypot(x - size / 2, y - size / 2);
const disk = (size: number, ink: number): Paint => (x, y) => (r(size, x, y) <= size / 2 ? ink : null);
const ring = (size: number, ink: number, border: number): Paint => (x, y) => {
  const d = r(size, x, y);
  return d <= size / 2 && d >= size / 2 - border ? ink : null;
};
const dashedRing = (size: number, ink: number, border: number): Paint => (x, y) => {
  const on = ring(size, ink, border)(x, y);
  const angle = Math.atan2(y - size / 2, x - size / 2);
  return on != null && Math.floor(((angle + Math.PI) / (2 * Math.PI)) * 12) % 2 === 0 ? on : null;
};

const PAGE = 250; // the leaf, in grayscale
const OFFSETS = [0, 0.25, 0.5, 0.75];

test("the four StatusMark shapes stay distinct without colour, wherever layout puts them", () => {
  for (const offset of OFFSETS) {
    for (const pad of [0, 3]) {
      const marks = {
        Current: shapeMask(raster(12, PAGE, disk(12, 30), offset, pad)),
        "Due soon": shapeMask(raster(12, PAGE, ring(12, 110, 3), offset, pad)),
        // The overdue mark is an 8px light dot on the alarm pill, so its own background is the pill.
        Overdue: shapeMask(raster(8, 95, disk(8, 255), offset, pad)),
        "No record": shapeMask(raster(12, PAGE, dashedRing(12, 120, 2), offset, pad)),
      };
      assert.deepEqual(sameShapePairs(marks), [], `offset ${offset}, pad ${pad}`);
    }
  }
});

test("a seeded colour-only design fails: four same dots in four grey levels", () => {
  const colourOnly = {
    Current: raster(12, PAGE, disk(12, 30)),
    "Due soon": raster(12, PAGE, disk(12, 110), 0.25),
    Overdue: raster(12, PAGE, disk(12, 95), 0.5),
    "No record": raster(12, PAGE, disk(12, 200), 0.75),
  };
  // Their bytes all differ, which is why the old byte-for-byte screenshot compare passed this design.
  const images = Object.values(colourOnly);
  for (let i = 0; i < images.length; i++) {
    for (let j = i + 1; j < images.length; j++) assert.ok(images[i].data.some((v, k) => v !== images[j].data[k]));
  }
  const masks = Object.fromEntries(Object.entries(colourOnly).map(([k, g]) => [k, shapeMask(g)]));
  assert.equal(sameShapePairs(masks).length, 6, "every pair is the same shape");
});

test("the same shape in another grey at any subpixel offset is the same; a size change is not", () => {
  for (const o1 of OFFSETS) {
    for (const o2 of OFFSETS) {
      for (const [a, b] of [[ring(12, 30, 3), ring(12, 180, 3)], [disk(12, 30), disk(12, 200)]]) {
        assert.ok(sameShape(shapeOf(shapeMask(raster(12, PAGE, a, o1, 2))), shapeOf(shapeMask(raster(12, PAGE, b, o2, 2)))), `${o1} ${o2}`);
      }
    }
  }
  assert.equal(sameShape(shapeOf(shapeMask(raster(8, PAGE, disk(8, 30)))), shapeOf(shapeMask(raster(12, PAGE, disk(12, 30))))), false);
});

test("a mark with no contrast has an empty mask", () => {
  assert.equal(shapeMask(raster(12, PAGE, disk(12, PAGE - 4))).area, 0);
});
