// ===========================================================================
// Magic-byte sniffing and the image gate, with no decoder attached (SEC-03/04).
// Safe to import anywhere, including client code: nothing here loads sharp.
// lib/images/guard.ts re-exports it next to the only sharp() entry points.
// ===========================================================================

/** 40 megapixels: a 12 MP phone page has room; a 16k x 16k bomb (268 MP) does not. */
export const MAX_INPUT_PIXELS = 40_000_000;

export type ImageFormat = "jpeg" | "png" | "webp";
export const IMAGE_FORMATS: readonly ImageFormat[] = ["jpeg", "png", "webp"];
export const IMAGE_MIME: Record<ImageFormat, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

/** A refused image. `status` is the HTTP answer a route should give (415 wrong type, 413 too many pixels, 422 unreadable). */
export class ImageGuardError extends Error {
  readonly status: 413 | 415 | 422;
  constructor(message: string, status: 413 | 415 | 422) {
    super(message);
    this.name = "ImageGuardError";
    this.status = status;
  }
}

const ascii = (b: Uint8Array, at: number, text: string) =>
  b.length >= at + text.length && [...text].every((c, i) => b[at + i] === c.charCodeAt(0));
const be16 = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];
const be32 = (b: Uint8Array, at: number) => ((b[at] << 24) >>> 0) + (b[at + 1] << 16) + (b[at + 2] << 8) + b[at + 3];
const le16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const le24 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);

/** The raster format the bytes really are, from their magic numbers; null for anything else (SVG, HTML, GIF, HEIC, PDF…). */
export function sniffImage(bytes: Uint8Array): ImageFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 8 && be32(bytes, 0) === 0x89504e47 && be32(bytes, 4) === 0x0d0a1a0a) return "png";
  if (ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WEBP")) return "webp";
  return null;
}

/** JPEG start-of-frame markers that carry the frame size (not DHT C4, JPG C8 or DAC CC). */
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/** Pixel dimensions from the file header alone (nothing is decoded); null when the header is missing or malformed. */
export function imageDimensions(bytes: Uint8Array, format: ImageFormat): { width: number; height: number } | null {
  if (format === "png") {
    if (bytes.length < 24 || !ascii(bytes, 12, "IHDR")) return null;
    return { width: be32(bytes, 16), height: be32(bytes, 20) };
  }
  if (format === "webp") {
    if (ascii(bytes, 12, "VP8X") && bytes.length >= 30) return { width: le24(bytes, 24) + 1, height: le24(bytes, 27) + 1 };
    if (ascii(bytes, 12, "VP8L") && bytes.length >= 25 && bytes[20] === 0x2f) {
      const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (ascii(bytes, 12, "VP8 ") && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a)
      return { width: le16(bytes, 26) & 0x3fff, height: le16(bytes, 28) & 0x3fff };
    return null;
  }
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    if (marker === 0xff) { i++; continue; } // fill byte
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null; // end of image / scan data before any frame header
    if (SOF.has(marker)) return { width: be16(bytes, i + 7), height: be16(bytes, i + 5) };
    i += 2 + be16(bytes, i + 2);
  }
  return null;
}

const NAMES: Record<ImageFormat, string> = { jpeg: "JPEG", png: "PNG", webp: "WebP" };
const list = (formats: readonly ImageFormat[]) => {
  const n = formats.map((f) => NAMES[f]);
  return n.length > 1 ? `${n.slice(0, -1).join(", ")} or ${n.at(-1)}` : n[0];
};

/**
 * The magic-byte gate (SEC-04): the bytes must really be one of `allowed`, with a readable header of at most
 * MAX_INPUT_PIXELS. Throws ImageGuardError otherwise. Runs in microseconds and decodes nothing.
 */
export function assertImageBytes(
  bytes: Uint8Array,
  allowed: readonly ImageFormat[] = IMAGE_FORMATS,
): { format: ImageFormat; width: number; height: number } {
  const format = bytes.length ? sniffImage(bytes) : null;
  if (!format || !allowed.includes(format)) throw new ImageGuardError(`This file is not a ${list(allowed)} image.`, 415);
  const size = imageDimensions(bytes, format);
  if (!size || size.width < 1 || size.height < 1) throw new ImageGuardError("This image could not be read.", 422);
  if (size.width * size.height > MAX_INPUT_PIXELS)
    throw new ImageGuardError("This image is too large to process. Use a photo of at most 40 megapixels.", 413);
  return { format, ...size };
}
