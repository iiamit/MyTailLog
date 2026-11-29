import { createHash } from "node:crypto";
import { resolve, sep } from "node:path";
import { assertImageBytes, decodeImage, ImageGuardError } from "@/lib/images/guard";

// Re-encoding a stored page scan (SEC-04 batch job, scripts/reencode-page-images.ts). A scan that passes the
// guard is decoded and written back as a plain baseline JPEG, so the stored bytes match the image/jpeg its key and
// content type promise. The output carries no input metadata: its only EXIF is the orientation tag (when the scan
// had one) and a Software marker, and there is no ICC profile, XMP, IPTC or comment. Anything the guard refuses is
// reported for a person to look at; it is never deleted or rewritten here.
//
// The job is idempotent: a scan this job already wrote (baseline JPEG, the marker in its EXIF, nothing else in its
// header and nothing after its end) is skipped, so a second --apply rewrites nothing and costs no JPEG generation.

export type ReencodePlan =
  | { action: "reencode"; bytes: Buffer; before: string; after: string; from: string }
  | { action: "skip"; before: string }
  | { action: "refuse"; reason: string; before: string };

/** The EXIF Software tag on every scan this job writes. Bump the version to force a new pass. */
export const REENCODE_MARK = "MyTailLog page re-encode v1";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/**
 * Whether these JPEG bytes are already this job's output: SOI, then only APP0 (JFIF), one APP1 (Exif) holding the
 * marker, tables and a baseline frame before the first scan, and EOI as the last two bytes. A COM or APP2..APP15
 * segment, a progressive frame, a second APP1 or trailing bytes all mean "re-encode".
 */
export function isReencodedJpeg(b: Buffer): boolean {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) return false;
  let marked = false;
  let baseline = false;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return false;
    const m = b[i + 1];
    const len = b.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > b.length) return false;
    const body = b.subarray(i + 4, i + 2 + len);
    if (m === 0xda) return marked && baseline; // SOS: entropy-coded data runs to EOI.
    if (m === 0xe1) {
      if (marked || body.subarray(0, 6).toString("latin1") !== "Exif\0\0" || !body.includes(REENCODE_MARK, 0, "latin1")) return false;
      marked = true;
    } else if (m === 0xc0) baseline = true;
    else if (![0xe0, 0xdb, 0xc4, 0xdd].includes(m)) return false; // APP0, DQT, DHT, DRI
    i += 2 + len;
  }
  return false;
}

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
  if (format === "jpeg" && isReencodedJpeg(stored)) return { action: "skip", before };
  try {
    const meta = await decodeImage(stored).metadata();
    // Browsers honour the EXIF orientation of a scan; keep only that tag so the page (and its field boxes) don't
    // turn. withExif replaces the input's EXIF (GPS, camera, owner fields) instead of merging it.
    const ifd0: Record<string, string> = { Software: REENCODE_MARK };
    if (meta.orientation && meta.orientation !== 1) ifd0.Orientation = String(meta.orientation);
    const bytes = await decodeImage(stored)
      .withExif({ IFD0: ifd0 })
      .jpeg({ quality: 90, progressive: false })
      .toBuffer();
    return { action: "reencode", bytes, before, after: sha(bytes), from: format };
  } catch (e) {
    return { action: "refuse", reason: e instanceof Error ? e.message : "This image could not be decoded.", before };
  }
}

/** Inbox pages are immutable by design (0118); their sha256 is recorded on the inbox item. */
export const skipReencodePath = (path: string) => /^[^/]+\/inbox\//.test(path);

/**
 * Where the original of a stored object is saved before it is rewritten: under backupDir, never outside it. The
 * storage path comes from the database, so a path with "..", an absolute path or a drive letter is refused.
 */
export function backupTarget(backupDir: string, storagePath: string): string | null {
  const root = resolve(backupDir);
  // Storage keys are ids and slashes; any ".." is refused outright, and the resolved target is checked as well.
  if (!storagePath || storagePath.indexOf("..") !== -1 || /^[\\/]|^[A-Za-z]:|\0/.test(storagePath)) return null;
  const target = resolve(root, storagePath);
  return target.startsWith(root + sep) ? target : null;
}
