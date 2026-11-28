import { createHash } from "node:crypto";
import { assertImageBytes, decodeImage, ImageGuardError } from "@/lib/images/guard";

// Re-encoding a stored page scan (SEC-04 batch job, scripts/reencode-page-images.ts). A scan that passes the
// guard is decoded and written back as a plain JPEG, so the stored bytes match the image/jpeg its key and
// content type promise, and nothing but pixels (and the orientation tag) survives. Anything the guard refuses
// is reported for a person to look at; it is never deleted or rewritten here.

export type ReencodePlan =
  | { action: "reencode"; bytes: Buffer; before: string; after: string; from: string }
  | { action: "refuse"; reason: string; before: string };

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** What to do with one stored scan. Pure apart from the decode: writes nothing. */
export async function planReencode(stored: Buffer): Promise<ReencodePlan> {
  const before = sha(stored);
  let format: string;
  try {
    format = assertImageBytes(stored).format;
  } catch (e) {
    if (e instanceof ImageGuardError) return { action: "refuse", reason: e.message, before };
    throw e;
  }
  try {
    const meta = await decodeImage(stored).metadata();
    let pipeline = decodeImage(stored);
    // Browsers honour the EXIF orientation of a scan; keep the tag so the page (and its field boxes) don't turn.
    if (meta.orientation && meta.orientation !== 1) pipeline = pipeline.withMetadata({ orientation: meta.orientation });
    const bytes = await pipeline.jpeg({ quality: 90 }).toBuffer();
    return { action: "reencode", bytes, before, after: sha(bytes), from: format };
  } catch (e) {
    return { action: "refuse", reason: e instanceof Error ? e.message : "This image could not be decoded.", before };
  }
}

/** Inbox pages are immutable by design (0118); their sha256 is recorded on the inbox item. */
export const skipReencodePath = (path: string) => /^[^/]+\/inbox\//.test(path);
