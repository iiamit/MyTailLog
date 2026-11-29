// Seeded calls for .semgrep/sharp.yml. Never imported or run.
// ruleid: sharp-outside-image-guard
import sharp from "sharp";
// ruleid: sharp-outside-image-guard
import * as vips from "sharp";
// ok: sharp-outside-image-guard
import type { Sharp } from "sharp";
import { decodeImage } from "../apps/web/src/lib/images/guard";

export async function seeded(bytes: Buffer): Promise<Sharp[]> {
  return [
    // ruleid: sharp-outside-image-guard
    sharp(bytes),
    // ruleid: sharp-outside-image-guard
    sharp(bytes, { limitInputPixels: 40_000_000 }),
    // ok: sharp-outside-image-guard
    decodeImage(bytes),
    // ruleid: sharp-outside-image-guard
    (await import("sharp")).default(bytes),
    vips.default(bytes),
  ];
}
