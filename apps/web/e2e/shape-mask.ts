// Shape comparison for the grayscale status-mark check (TST-08, 00 §3.6: status never rests on colour
// alone). Kept free of Playwright so node:test can prove it catches a colour-only mark.
//
// A grayscale screenshot still keeps brightness, so four same-shaped dots in four hues come out as four
// grey levels and their bytes differ. Comparing bytes therefore passes a colour-only design. Here each
// mark becomes a binary mask of "where the mark is", measured against the mark's own background and its
// own strongest contrast, so brightness and polarity drop out. The mask is then described by geometry
// that subpixel placement cannot move much (size, fill, open middle, pieces): a filled dot, a ring, a
// dashed ring and a small dot on a pill differ; the same dot in four colours does not.

/** An 8-bit single-channel image, row-major. */
export type Gray = { data: Uint8Array; width: number; height: number };
export type Mask = { bits: Uint8Array; width: number; height: number; area: number };

/** Fill shares closer than this count as the same (antialiasing moves a 12px dot's fill by a few points). */
export const SAME_FILL_WITHIN = 0.15;

/** Contrast under this (out of 255) is no mark at all: an invisible mark has an empty mask. */
const VISIBLE = 12;

/**
 * The mark's footprint: pixels whose distance from the background (the median corner) is at least half
 * the strongest distance in the image. Halving the mark's own peak keeps antialiased edges on the same
 * side of the line whatever the mark's colour.
 */
export function shapeMask({ data, width, height }: Gray): Mask {
  const at = (x: number, y: number) => data[y * width + x];
  const corners = [at(0, 0), at(width - 1, 0), at(0, height - 1), at(width - 1, height - 1)].sort((a, b) => a - b);
  const background = (corners[1] + corners[2]) / 2;
  let peak = 0;
  for (const v of data) peak = Math.max(peak, Math.abs(v - background));
  const bits = new Uint8Array(width * height);
  let area = 0;
  if (peak >= VISIBLE) {
    for (let i = 0; i < bits.length; i++) {
      if (Math.abs(data[i] - background) * 2 >= peak) {
        bits[i] = 1;
        area++;
      }
    }
  }
  return { bits, width, height, area };
}

/**
 * What a mark looks like once colour and position are gone: its footprint's size, how much of that box
 * it fills, whether its middle is open (a ring) and how many separate pieces it has (a dashed ring).
 * Each of these survives subpixel placement and antialiasing, which a pixel-by-pixel compare does not.
 */
export type Shape = { width: number; height: number; fill: number; hollow: boolean; parts: number };

export function shapeOf(m: Mask): Shape {
  let x0 = m.width, y0 = m.height, x1 = -1, y1 = -1;
  for (let y = 0; y < m.height; y++) {
    for (let x = 0; x < m.width; x++) {
      if (!m.bits[y * m.width + x]) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) return { width: 0, height: 0, fill: 0, hollow: false, parts: 0 };
  const width = x1 - x0 + 1;
  const height = y1 - y0 + 1;
  // Open middle: the central quarter of the footprint's box holds no mark pixel.
  let middle = 0;
  for (let y = y0 + Math.floor((height * 3) / 8); y <= y0 + Math.ceil((height * 5) / 8) - 1; y++) {
    for (let x = x0 + Math.floor((width * 3) / 8); x <= x0 + Math.ceil((width * 5) / 8) - 1; x++) middle += m.bits[y * m.width + x];
  }
  // Pieces: 8-connected groups of at least two pixels (a lone antialiasing speck is not a piece).
  const seen = new Uint8Array(m.bits.length);
  let parts = 0;
  for (let i = 0; i < m.bits.length; i++) {
    if (!m.bits[i] || seen[i]) continue;
    let size = 0;
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const p = stack.pop()!;
      size++;
      const px = p % m.width, py = (p - px) / m.width;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx, ny = py + dy, n = ny * m.width + nx;
          if (nx >= 0 && ny >= 0 && nx < m.width && ny < m.height && m.bits[n] && !seen[n]) {
            seen[n] = 1;
            stack.push(n);
          }
        }
      }
    }
    if (size >= 2) parts++;
  }
  return { width, height, fill: m.area / (width * height), hollow: middle === 0, parts };
}

/** Two marks are the same shape when size (within a pixel), fill, open middle and pieces all agree. */
export function sameShape(a: Shape, b: Shape): boolean {
  return (
    Math.abs(a.width - b.width) <= 1 &&
    Math.abs(a.height - b.height) <= 1 &&
    Math.abs(a.fill - b.fill) < SAME_FILL_WITHIN &&
    a.hollow === b.hollow &&
    a.parts === b.parts
  );
}

export const describeShape = (s: Shape) =>
  `${s.width}x${s.height} fill ${s.fill.toFixed(2)}${s.hollow ? " hollow" : ""}${s.parts > 1 ? ` ${s.parts} pieces` : ""}`;

/** Pairs of named marks whose shapes are the same once colour is gone. */
export function sameShapePairs(masks: Record<string, Mask>): [string, string][] {
  const shapes = Object.fromEntries(Object.entries(masks).map(([k, m]) => [k, shapeOf(m)]));
  const names = Object.keys(shapes);
  const out: [string, string][] = [];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) if (sameShape(shapes[names[i]], shapes[names[j]])) out.push([names[i], names[j]]);
  }
  return out;
}
