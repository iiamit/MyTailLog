import { AsyncLocalStorage } from "node:async_hooks";
import sharp, { type Sharp } from "sharp";

// ===========================================================================
// The one door to sharp/libvips (SEC-04). Untrusted bytes reach an image decoder
// only through decodeImage(): its magic-byte gate runs first, so SVG, HTML,
// AVIF/HEIF or a PDF declared as "image/png" never reach librsvg or libheif, and
// its header check refuses a decompression bomb before any pixel is decoded.
// Every decode then carries the same pixel cap and failOn, so a bomb the header
// check missed still stops inside libvips with an error, not an OOM.
//
// Semgrep (.semgrep/sharp.yml) bans importing or calling sharp anywhere else in
// apps/web/src and apps/web/scripts. Add helpers here, not new sharp() calls.
// ===========================================================================

export * from "./sniff";
import { assertImageBytes, IMAGE_FORMATS, MAX_INPUT_PIXELS, type ImageFormat } from "./sniff";

/** Options for every sharp() decode. failOn "error" refuses corrupt input; benign warnings still decode. */
export const SHARP_DECODE = Object.freeze({ limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" as const });

/** A sharp pipeline over untrusted bytes, after the gate, with the pixel cap and failOn set. */
export function decodeImage(bytes: Buffer, allowed: readonly ImageFormat[] = IMAGE_FORMATS): Sharp {
  assertImageBytes(bytes, allowed);
  return sharp(bytes, SHARP_DECODE);
}

/** A blank canvas we draw on ourselves (nothing untrusted is decoded). Overlays still go through decodeImage first. */
export function blankCanvas(width: number, height: number, background = "white"): Sharp {
  return sharp({ create: { width, height, channels: 3, background }, ...SHARP_DECODE });
}

/** Raw pixels we produced ourselves (a test fixture, a generated page), encoded through the same limits. */
export function rawImage(pixels: Buffer, raw: { width: number; height: number; channels: 1 | 2 | 3 | 4 }): Sharp {
  return sharp(pixels, { raw, ...SHARP_DECODE });
}

// --- Worker limits ------------------------------------------------------------

let workerConfigured = false;
/**
 * The reader cron decodes pages for several claimed pages at once. One libvips thread per pipeline and no
 * operation cache keep a burst of large pages from multiplying memory; withImageSlot serializes the decodes.
 */
export function configureImageWorker(): void {
  if (workerConfigured) return;
  sharp.concurrency(1);
  sharp.cache(false);
  workerConfigured = true;
}

/**
 * At most this many sharp pipelines run at once in this process. The slot is process-wide: the reader cron's pages
 * and the web requests that decode on the same instance (inbox verifyOriginal, stagePage, approve) share it.
 */
export const MAX_IMAGE_JOBS = 1;
let running = 0;
const waiting: (() => void)[] = [];
const holdingSlot = new AsyncLocalStorage<true>();

/**
 * Run one image job when a slot is free. The provider calls between image jobs still run in parallel.
 * Reentrant: image work started from inside a job (directly or through a helper that takes the slot itself) runs
 * inline in the job's slot, since waiting for the slot the job already holds would never return.
 */
export async function withImageSlot<T>(job: () => Promise<T>): Promise<T> {
  if (holdingSlot.getStore()) return job();
  // A finishing job hands its slot straight to the next waiter, so a newcomer can't slip in between.
  if (running >= MAX_IMAGE_JOBS) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    return await holdingSlot.run(true, job);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}
