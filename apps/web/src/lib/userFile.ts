import { sniffImage, IMAGE_MIME } from "@/lib/images/sniff";

// ===========================================================================
// Serving bytes a user uploaded (SEC-03). The stored mime_type and the storage
// object's content type are both user-controlled, so neither decides how a
// browser treats the response. The type comes from the bytes themselves; only
// the exact inline list below renders in the browser, and everything else is
// an attachment of application/octet-stream. Every response also carries a
// locked-down CSP, nosniff and CORP, so even a file that slipped through could
// not run script on the app origin or be read cross-origin.
// ===========================================================================

/** The only types a user file may render as in the browser. */
export const INLINE_MIME = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const;
export type InlineMime = (typeof INLINE_MIME)[number];

/**
 * The CSP on every user file except an inline PDF: a sandboxed document with no script, no network and no framing.
 * An image viewed on its own still renders (img-src 'self' covers the image document).
 */
export const USER_FILE_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'none'";
/**
 * An inline PDF can't carry `sandbox`: Chrome refuses to start its PDF viewer in a sandboxed document. Only bytes
 * that start with %PDF- are served inline, as application/pdf with nosniff, so they never parse as HTML; the Vault
 * frames them on our own pages only.
 */
export const USER_PDF_CSP = "frame-ancestors 'self'";

/** How far into a file a PDF reader looks for the header (some scanners and mail gateways prepend bytes). */
export const PDF_HEADER_WINDOW = 1024;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

/** Where %PDF- starts within the first PDF_HEADER_WINDOW bytes, or -1. */
export function pdfHeaderOffset(bytes: Uint8Array): number {
  const last = Math.min(bytes.length - PDF_MAGIC.length, PDF_HEADER_WINDOW - PDF_MAGIC.length);
  for (let i = 0; i <= last; i++) if (PDF_MAGIC.every((b, j) => bytes[i + j] === b)) return i;
  return -1;
}

/**
 * The type the bytes really are: PDF, JPEG, PNG, WebP or HEIC/HEIF, else null. A PDF whose header is not at byte 0
 * still counts as a PDF (readers accept it), but userFileHeaders serves it only as an attachment.
 */
export function sniffMime(bytes: Uint8Array): string | null {
  if (pdfHeaderOffset(bytes) === 0) return "application/pdf";
  const image = sniffImage(bytes);
  if (image) return IMAGE_MIME[image];
  // ISO-BMFF ftyp box with a HEIF brand (iPhone photos). Served only as a download.
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp") {
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"].includes(brand)) return "image/heic";
  }
  if (pdfHeaderOffset(bytes) > 0) return "application/pdf";
  return null;
}

export const isInlineMime = (mime: string | null): mime is InlineMime => !!mime && (INLINE_MIME as readonly string[]).includes(mime);

/** A stored document mime type the database accepts (0121 CHECK), normalized, or null for anything else. */
export function allowedDocumentMime(value: unknown): InlineMime | null {
  if (typeof value !== "string") return null;
  const mime = value.split(";")[0].trim().toLowerCase();
  return isInlineMime(mime) ? mime : null;
}

/**
 * Why a Vault upload is refused, or null when it may be stored (SEC-03): the declared type must be one of the four
 * and the bytes must really be that type. An SVG or HTML file declared as image/png is refused.
 */
export function documentUploadProblem(bytes: Uint8Array, declared: string): { status: 415; error: string } | null {
  if (!isInlineMime(declared)) return { status: 415, error: "Unsupported file — upload a PDF or an image (JPEG/PNG/WebP)." };
  if (sniffMime(bytes) !== declared)
    return { status: 415, error: "This file's contents don't match its type. Upload a PDF or a JPEG, PNG or WebP image." };
  return null;
}

/** RFC 6266 filename: an ASCII fallback plus the UTF-8 original, with no quote, backslash or line break. */
export function dispositionFilename(name: string | null | undefined, fallback = "file"): string {
  const clean = (name ?? "").replace(/[\u0000-\u001f\u007f"\\]/g, "").trim().slice(0, 200) || fallback;
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_");
  return `filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}

export type UserFileOptions = {
  fileName?: string | null;
  /** Force a save-as even for an inline type (`?download`). */
  download?: boolean;
  cacheControl: string;
};

/** The headers for serving these bytes: type from the bytes, inline only for INLINE_MIME, and the lock-down set. */
export function userFileHeaders(bytes: Uint8Array, opts: UserFileOptions): Record<string, string> {
  const sniffed = sniffMime(bytes);
  // A PDF with bytes before its header renders only as a download: whatever precedes %PDF- is not ours to show.
  const inline = !opts.download && isInlineMime(sniffed) && !(sniffed === "application/pdf" && pdfHeaderOffset(bytes) !== 0);
  const type = isInlineMime(sniffed) || sniffed === "image/heic" ? sniffed : "application/octet-stream";
  const pdfInline = inline && type === "application/pdf";
  const headers: Record<string, string> = {
    "content-type": type,
    "content-disposition": `${inline ? "inline" : "attachment"}; ${dispositionFilename(opts.fileName)}`,
    "cache-control": opts.cacheControl,
    "content-security-policy": pdfInline ? USER_PDF_CSP : USER_FILE_CSP,
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
  };
  if (pdfInline) headers["x-frame-options"] = "SAMEORIGIN";
  return headers;
}

/** The Response for a stored user file. Use for every route that returns user bytes. */
export function userFileResponse(bytes: Buffer | Uint8Array, opts: UserFileOptions): Response {
  const body = new Uint8Array(bytes);
  return new Response(body, { headers: userFileHeaders(body, opts) });
}
