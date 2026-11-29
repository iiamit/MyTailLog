import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import sharp from "sharp";
import {
  assertImageBytes, decodeImage, imageDimensions, ImageGuardError, MAX_INPUT_PIXELS, SHARP_DECODE, sniffImage,
  withImageSlot,
} from "../src/lib/images/guard";
import { join, resolve } from "node:path";
import { backupTarget, isReencodedJpeg, planReencode, REENCODE_MARK, skipReencodePath } from "../src/lib/images/reencode";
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

test("re-encode batch: only the orientation tag survives; GPS, owner EXIF, XMP and ICC are dropped", async () => {
  const tagged = await sharp({ create: { width: 40, height: 30, channels: 3, background: "white" } })
    .withMetadata({ orientation: 6 })
    .withExifMerge({
      IFD0: { Artist: "SECRET-ARTIST", Copyright: "SECRET-COPYRIGHT" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "37/1 46/1 0/1" },
    })
    .withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">SECRET-XMP</rdf:RDF></x:xmpmeta>')
    .withIccProfile("p3")
    .jpeg()
    .toBuffer();
  const inMeta = await sharp(tagged).metadata();
  assert.equal(inMeta.orientation, 6);
  assert.ok(inMeta.xmp && inMeta.icc && inMeta.exif?.includes("SECRET-ARTIST"), "the fixture carries the metadata");
  const plan = await planReencode(tagged);
  assert.equal(plan.action, "reencode");
  if (plan.action !== "reencode") return;
  const out = await sharp(plan.bytes).metadata();
  assert.equal(out.orientation, 6, "the page keeps its orientation");
  assert.equal(out.xmp, undefined);
  assert.equal(out.icc, undefined);
  assert.equal(out.iptc, undefined);
  for (const secret of ["SECRET-ARTIST", "SECRET-COPYRIGHT", "SECRET-XMP", "GPS"])
    assert.ok(!plan.bytes.includes(secret), `${secret} is gone`);
  assert.ok(out.exif?.includes(REENCODE_MARK));
});

test("re-encode batch is idempotent: its own output is skipped, anything else is re-encoded", async () => {
  const first = await planReencode(await png(40, 30));
  assert.equal(first.action, "reencode");
  if (first.action !== "reencode") return;
  assert.equal(isReencodedJpeg(first.bytes), true);
  assert.deepEqual(await planReencode(first.bytes), { action: "skip", before: first.after });
  // A plain phone JPEG, a progressive one, trailing bytes after EOI, or a COM segment smuggled in are re-encoded.
  const plain = await sharp({ create: { width: 40, height: 30, channels: 3, background: "white" } }).jpeg().toBuffer();
  const progressive = await sharp(first.bytes).withExif({ IFD0: { Software: REENCODE_MARK } }).jpeg({ progressive: true }).toBuffer();
  const trailing = Buffer.concat([first.bytes, Buffer.from("<script>alert(1)</script>")]);
  const comment = Buffer.concat([first.bytes.subarray(0, 2), Buffer.from([0xff, 0xfe, 0x00, 0x08]), Buffer.from("<svg>"), Buffer.from([0]), first.bytes.subarray(2)]);
  for (const [name, b] of Object.entries({ plain, progressive, trailing, comment })) {
    assert.equal(isReencodedJpeg(b), false, name);
    assert.notEqual((await planReencode(b)).action, "skip", name);
  }
});

test("re-encode backups stay under --backup-dir whatever the stored path says", () => {
  const dir = resolve("backups");
  assert.equal(backupTarget("backups", "ac-1/lb-1/page.jpg"), join(dir, "ac-1", "lb-1", "page.jpg"));
  for (const bad of ["../escape.jpg", "ac/../../escape.jpg", "/etc/passwd", "\\server\\share\\x.jpg", "C:/Windows/x.jpg", "", "..", "a\0b"])
    assert.equal(backupTarget("backups", bad), null, bad);
});

test("the image slot is reentrant: a job that takes the slot again runs inline instead of deadlocking", async () => {
  const outer = withImageSlot(async () => {
    const inner = await withImageSlot(async () => withImageSlot(async () => "nested"));
    return `outer+${inner}`;
  });
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("deadlocked")), 2000).unref());
  assert.equal(await Promise.race([outer, timeout]), "outer+nested");
  // The slot is free again afterwards, and unrelated callers still queue one at a time.
  const order: number[] = [];
  await Promise.all([1, 2].map((n) => withImageSlot(async () => { order.push(n); await new Promise((r) => setTimeout(r, 5)); order.push(n); })));
  assert.deepEqual(order, [1, 1, 2, 2]);
});
