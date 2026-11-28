import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import sharp from "sharp";
import {
  assertImageBytes, decodeImage, imageDimensions, ImageGuardError, MAX_INPUT_PIXELS, SHARP_DECODE, sniffImage,
  withImageSlot,
} from "../src/lib/images/guard";
import { planReencode, skipReencodePath } from "../src/lib/images/reencode";
import { recoverMixedOrientation } from "../src/lib/extraction/orientation";

// SEC-04 and its TST-04 regression suite: untrusted bytes never reach sharp/libvips unchecked. A decompression bomb
// and SVG-in-disguise both come back as a clean ImageGuardError, before any decode and without an OOM.

const crc32 = (b: Buffer) => {
  let c = ~0;
  for (const byte of b) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

/** A real, valid 16384 x 16384 PNG (1-bit grey, all white): 268 MP that compresses to a few tens of kB. */
function pngBomb(side = 16384): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(side, 0);
  ihdr.writeUInt32BE(side, 4);
  ihdr[8] = 1; // bit depth
  ihdr[9] = 0; // greyscale
  const row = Buffer.alloc(1 + side / 8, 0xff);
  row[0] = 0; // filter: none
  const raw = Buffer.alloc(row.length * side);
  for (let y = 0; y < side; y++) row.copy(raw, y * row.length);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}

const svgAsPng = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
const png = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: "white" } }).png().toBuffer();

function refused(fn: () => unknown, status: number) {
  assert.throws(fn, (e: unknown) => e instanceof ImageGuardError && e.status === status);
}

test("magic bytes and header dimensions for JPEG, PNG and WebP (lossy, lossless, extended)", async () => {
  const base = sharp({ create: { width: 640, height: 480, channels: 3, background: "white" } });
  const cases = [
    ["jpeg", await base.clone().jpeg().toBuffer()],
    ["jpeg", await base.clone().jpeg({ progressive: true }).toBuffer()],
    ["png", await base.clone().png().toBuffer()],
    ["webp", await base.clone().webp().toBuffer()],
    ["webp", await base.clone().webp({ lossless: true }).toBuffer()],
    ["webp", await sharp({ create: { width: 640, height: 480, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } } }).webp().toBuffer()],
  ] as const;
  for (const [format, bytes] of cases) {
    assert.equal(sniffImage(bytes), format);
    assert.deepEqual(imageDimensions(bytes, format), { width: 640, height: 480 }, format);
  }
});

test("a 16k x 16k PNG bomb is refused by the gate before decoding (413), and libvips refuses it too", async () => {
  const bomb = pngBomb();
  assert.ok(bomb.length < 200_000, "the bomb is small on disk");
  assert.deepEqual(imageDimensions(bomb, "png"), { width: 16384, height: 16384 });
  refused(() => assertImageBytes(bomb), 413);
  refused(() => decodeImage(bomb), 413);
  // Defence in depth: the same bytes through the shared sharp options stop at the pixel cap, not in an OOM.
  await assert.rejects(sharp(bomb, SHARP_DECODE).raw().toBuffer(), /pixel limit/i);
  assert.equal(SHARP_DECODE.limitInputPixels, 40_000_000);
  assert.equal(SHARP_DECODE.failOn, "error");
});

test("SVG bytes declared as PNG never reach a decoder (415); so do HTML, GIF, PDF and empty input", () => {
  for (const bytes of [svgAsPng, Buffer.from("<html></html>"), Buffer.from("GIF89a\x01\x00\x01\x00"), Buffer.from("%PDF-1.4"), Buffer.alloc(0)]) {
    refused(() => assertImageBytes(bytes), 415);
    refused(() => decodeImage(bytes), 415);
  }
});

test("a PNG signature with a broken header is unreadable (422); the allowed list is honoured", async () => {
  refused(() => assertImageBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])), 422);
  const small = await png(10, 10);
  refused(() => assertImageBytes(small, ["jpeg"]), 415);
  assert.deepEqual(assertImageBytes(small), { format: "png", width: 10, height: 10 });
});

test("the cap sits at 40 MP: 6400 x 6250 passes the gate, 6400 x 6251 does not", () => {
  const header = (w: number, h: number) => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr)]);
  };
  assert.equal(6400 * 6250, MAX_INPUT_PIXELS);
  assert.equal(assertImageBytes(header(6400, 6250)).format, "png");
  refused(() => assertImageBytes(header(6400, 6251)), 413);
});

test("the reader's orientation pass returns the first read for a bomb or SVG page, with no extra model call", async () => {
  const first = { detected_page_count: 1, raw_text: "", unread_rotated_content: false, entries: [] };
  let calls = 0;
  for (const bytes of [pngBomb(), svgAsPng]) {
    const result = await recoverMixedOrientation(bytes.toString("base64"), first, async () => { calls++; return first; });
    assert.equal(result.entries.length, 0);
  }
  assert.equal(calls, 0);
});

test("image jobs run one at a time, in order, and a failing job frees its slot", async () => {
  let running = 0, peak = 0;
  const order: number[] = [];
  const job = (n: number, fail = false) => withImageSlot(async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    order.push(n);
    if (fail) throw new Error("decode failed");
    return n;
  });
  const results = await Promise.allSettled([job(1), job(2, true), job(3), job(4)]);
  assert.equal(peak, 1);
  assert.deepEqual(order, [1, 2, 3, 4]);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected", "fulfilled", "fulfilled"]);
});

test("re-encode batch: a PNG page becomes a plain JPEG; SVG and a bomb are reported, never rewritten", async () => {
  const plan = await planReencode(await png(40, 30));
  assert.equal(plan.action, "reencode");
  if (plan.action === "reencode") {
    assert.equal(plan.from, "png");
    assert.equal(sniffImage(plan.bytes), "jpeg");
    assert.deepEqual(imageDimensions(plan.bytes, "jpeg"), { width: 40, height: 30 });
    assert.notEqual(plan.before, plan.after);
  }
  for (const bytes of [svgAsPng, pngBomb()]) assert.equal((await planReencode(bytes)).action, "refuse");
  assert.equal(skipReencodePath("ac/inbox/item/page-1.jpg"), true);
  assert.equal(skipReencodePath("ac/lb/page.jpg"), false);
});
