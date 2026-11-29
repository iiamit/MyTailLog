import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  PHOTO_JPEG_QUALITY,
  PHOTO_MAX_LONG_EDGE,
  PHOTO_MAX_PIXELS,
  isPhotoFile,
  shrinkFormPhoto,
  shrinkPhoto,
  targetSize,
  type DecodedImage,
  type PhotoCodec,
  type Size,
} from "../src/lib/capture/shrinkPhoto";
import { MAX_INPUT_PIXELS } from "../src/lib/images/sniff";
import sharp from "sharp";

// Owner decision 2026-11-29 #5: browsers shrink photos before upload so they meet the server's 40 MP / byte caps.

test("the client bound matches the server's decode cap", () => {
  assert.equal(PHOTO_MAX_PIXELS, MAX_INPUT_PIXELS);
  assert.equal(PHOTO_MAX_LONG_EDGE, 4096);
  assert.equal(PHOTO_JPEG_QUALITY, 0.85);
});

test("targetSize bounds the long edge to 4096 and keeps the aspect ratio", () => {
  // A 48 MP phone photo, landscape and portrait.
  assert.deepEqual(targetSize(8000, 6000), { width: 4096, height: 3072 });
  assert.deepEqual(targetSize(6000, 8000), { width: 3072, height: 4096 });
  // Exactly on the bound, or under it: unchanged, never upscaled.
  assert.deepEqual(targetSize(4096, 3072), { width: 4096, height: 3072 });
  assert.deepEqual(targetSize(1200, 900), { width: 1200, height: 900 });
});

test("targetSize also bounds the area to 40 MP when a looser edge is asked for", () => {
  const s = targetSize(10_000, 8_000, 20_000);
  assert.ok(s.width * s.height <= 40_000_000, `${s.width}x${s.height}`);
  assert.ok(s.width * s.height > 39_000_000, "should not shrink much past the cap");
  assert.ok(Math.abs(s.width / s.height - 10_000 / 8_000) < 0.001);
});

test("targetSize never rounds back over a bound", () => {
  for (const [w, h] of [[4097, 4097], [9999, 1], [5000, 4999], [12345, 6789]]) {
    const s = targetSize(w, h);
    assert.ok(Math.max(s.width, s.height) <= 4096, `${w}x${h} -> ${s.width}x${s.height}`);
    assert.ok(s.width * s.height <= 40_000_000);
    assert.ok(s.width >= 1 && s.height >= 1);
  }
});

test("PDFs are not photos; images by type or extension are", () => {
  assert.equal(isPhotoFile({ name: "annual.pdf", type: "application/pdf" }), false);
  assert.equal(isPhotoFile({ name: "scan.PDF", type: "" }), false);
  assert.equal(isPhotoFile({ name: "IMG_0001.HEIC", type: "" }), true);
  assert.equal(isPhotoFile({ name: "plate.jpg", type: "image/jpeg" }), true);
  assert.equal(isPhotoFile({ name: "notes.txt", type: "text/plain" }), false);
});

/** A codec over plain numbers: records each encode and returns a blob whose size the test controls. */
function fakeCodec(width: number, height: number, bytesFor: (size: Size, quality: number) => number) {
  const encodes: { size: Size; quality: number }[] = [];
  let closed = 0;
  const codec: PhotoCodec = {
    async decode() {
      return { width, height, close: () => void closed++ } satisfies DecodedImage;
    },
    async encode(_img, size, quality) {
      encodes.push({ size, quality });
      return new Blob([new Uint8Array(bytesFor(size, quality))], { type: "image/jpeg" });
    },
  };
  return { codec, encodes, closed: () => closed };
}

test("a 48 MP photo is re-encoded as a 4096 px JPEG at 0.85", async () => {
  const f = fakeCodec(8000, 6000, () => 3_000_000);
  const file = new File([new Uint8Array(12_000_000)], "IMG_0042.HEIC", { type: "image/heic" });
  const out = await shrinkPhoto(file, { maxBytes: 25 * 1024 * 1024 }, f.codec);
  assert.notEqual(out, file);
  assert.equal(out.type, "image/jpeg");
  assert.equal(out.name, "IMG_0042.jpg");
  assert.deepEqual(f.encodes, [{ size: { width: 4096, height: 3072 }, quality: 0.85 }]);
  assert.equal(f.closed(), 1, "the decoded bitmap is released");
});

test("a photo that already fits is uploaded as chosen, not recompressed", async () => {
  const f = fakeCodec(2000, 1500, () => 1);
  const file = new File([new Uint8Array(900_000)], "plate.jpg", { type: "image/jpeg" });
  assert.equal(await shrinkPhoto(file, { maxBytes: 6 * 1024 * 1024 }, f.codec), file);
  assert.equal(f.encodes.length, 0);
});

test("a small HEIC is still converted, since the server only takes JPEG, PNG and WebP", async () => {
  const f = fakeCodec(2000, 1500, () => 500_000);
  const out = await shrinkPhoto(new File([new Uint8Array(800_000)], "a.heic", { type: "image/heic" }), {}, f.codec);
  assert.equal(out.type, "image/jpeg");
  assert.deepEqual(f.encodes[0].size, { width: 2000, height: 1500 });
});

test("over the byte cap: quality drops first, then the size shrinks", async () => {
  // Bytes scale with area and quality; the 6 MB squawk-photo cap needs both steps.
  const f = fakeCodec(8000, 6000, (s, q) => Math.round(s.width * s.height * q * 0.9));
  const file = new File([new Uint8Array(15_000_000)], "squawk.jpg", { type: "image/jpeg" });
  const cap = 6 * 1024 * 1024;
  const out = await shrinkPhoto(file, { maxBytes: cap }, f.codec);
  assert.ok(out.size <= cap, `${out.size} > ${cap}`);
  const qualities = f.encodes.map((e) => e.quality);
  assert.deepEqual(qualities.slice(0, 4), [0.85, 0.75, 0.65, 0.6]);
  assert.ok(f.encodes.at(-1)!.size.width < 4096, "the size shrank after quality reached its floor");
});

test("PDFs and undecodable files pass through untouched", async () => {
  const f = fakeCodec(1, 1, () => 1);
  const pdf = new File([new Uint8Array(10)], "annual.pdf", { type: "application/pdf" });
  assert.equal(await shrinkPhoto(pdf, {}, f.codec), pdf);
  const broken: PhotoCodec = { decode: () => Promise.reject(new Error("no")), encode: () => Promise.reject(new Error("no")) };
  const heic = new File([new Uint8Array(10)], "x.heic", { type: "image/heic" });
  assert.equal(await shrinkPhoto(heic, {}, broken), heic);
});

test("a photo the canvas can't encode is uploaded as chosen rather than failing", async () => {
  let closed = false;
  const codec: PhotoCodec = {
    decode: async () => ({ width: 8000, height: 6000, close: () => { closed = true; } }),
    encode: () => Promise.reject(new Error("out of memory")),
  };
  const big = new File([new Uint8Array(10)], "big.jpg", { type: "image/jpeg" });
  assert.equal(await shrinkPhoto(big, {}, codec), big);
  assert.ok(closed, "the decoded bitmap is released");
});

test("shrinkFormPhoto swaps the form's file for the shrunk one", async () => {
  const f = fakeCodec(8000, 6000, () => 2_000_000);
  const form = new FormData();
  form.set("file", new File([new Uint8Array(30_000_000)], "big.png", { type: "image/png" }));
  await shrinkFormPhoto(form, "file", { maxBytes: 25 * 1024 * 1024 }, f.codec);
  const file = form.get("file") as File;
  assert.equal(file.name, "big.jpg");
  assert.equal(file.size, 2_000_000);
});

test("real bytes: a 48 MP photo with EXIF orientation 6 uploads upright, at 4096 px and under 40 MP", async () => {
  // A codec with the browser's semantics (decode applies EXIF; encode resizes to JPEG), over libvips. The input is
  // over the server's cap on purpose, so this test-only codec lifts sharp's pixel limit.
  const open = (b: Buffer) => sharp(b, { limitInputPixels: false });
  type Img = DecodedImage & { bytes: Buffer };
  const codec: PhotoCodec<Img> = {
    async decode(file) {
      const bytes = await open(Buffer.from(await file.arrayBuffer())).rotate().toBuffer();
      const meta = await open(bytes).metadata();
      return { width: meta.width!, height: meta.height!, bytes };
    },
    async encode(img, size, quality) {
      const out = await open(img.bytes).resize(size.width, size.height, { fit: "fill" }).flatten({ background: "#fff" })
        .jpeg({ quality: Math.round(quality * 100) }).toBuffer();
      return new Blob([new Uint8Array(out)], { type: "image/jpeg" });
    },
  };
  // Stored 8000x6000 (landscape) with orientation 6: displayed 6000x8000 (portrait).
  const w = 8000, h = 6000;
  const pixels = Buffer.alloc(w * h * 3, 200);
  const stored = await sharp(pixels, { raw: { width: w, height: h, channels: 3 }, limitInputPixels: false }).jpeg({ quality: 50 }).withMetadata({ orientation: 6 }).toBuffer();
  const file = new File([new Uint8Array(stored)], "IMG_0001.jpg", { type: "image/jpeg" });
  const out = await shrinkPhoto(file, { maxBytes: 25 * 1024 * 1024 }, codec as PhotoCodec);
  const meta = await open(Buffer.from(await out.arrayBuffer())).metadata();
  assert.equal(meta.format, "jpeg");
  assert.equal(meta.width, 3072);
  assert.equal(meta.height, 4096);
  assert.ok(meta.width! * meta.height! <= MAX_INPUT_PIXELS);
});

test("every browser photo upload path shrinks before it posts", () => {
  const app = (p: string) => readFileSync(fileURLToPath(new URL(`../src/app/${p}`, import.meta.url)), "utf8");
  for (const p of [
    "(v2)/v2/aircraft/[id]/documents/DocForm.tsx",
    "(v2)/v2/aircraft/[id]/inbox/InboxClient.tsx",
    "(v2)/v2/aircraft/[id]/maintenance/squawks/Panels.tsx",
    "(v2)/v2/aircraft/[id]/oil/ImportReport.tsx",
    "(v1)/aircraft/[id]/documents/DocumentsClient.tsx",
    "(v1)/aircraft/[id]/oil-analysis/OilAnalysisClient.tsx",
  ]) {
    assert.match(app(p), /shrink(Form)?Photo\(/, `${p} should shrink photos before upload`);
  }
  // The review page's attachments, shared by both designs since the route trees stopped importing each other.
  const extras = readFileSync(fileURLToPath(new URL("../src/components/review/EntryExtras.tsx", import.meta.url)), "utf8");
  assert.match(extras, /shrinkPhoto\(/, "components/review/EntryExtras.tsx should shrink photos before upload");
  // Squawk photos (Controls.tsx and Panels.tsx) both go through Panels.uploadPhoto.
  assert.match(app("(v2)/v2/aircraft/[id]/maintenance/squawks/Controls.tsx"), /uploadPhoto\(/);
});
