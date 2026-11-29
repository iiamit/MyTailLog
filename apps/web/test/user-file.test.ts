import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import {
  allowedDocumentMime, dispositionFilename, documentUploadProblem, pdfHeaderOffset, sniffMime, userFileHeaders,
  userFileResponse, USER_FILE_CSP,
} from "../src/lib/userFile";

// SEC-03 (stored XSS through document.mime_type) and its TST-04 regression suite: the serve-file MIME policy. The
// stored mime_type and the storage content type are user-controlled; only the bytes decide the response type,
// only PDF/JPEG/PNG/WebP render inline, and every user-file response is sandboxed, nosniff and same-origin.

const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.domain)</script></svg>');
const html = Buffer.from("<!doctype html><script>alert(1)</script>");
const pdf = readFileSync(new URL("../e2e/fixtures/blank.pdf", import.meta.url));
const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(16)]);
const tiny = (format: "png" | "jpeg" | "webp") =>
  sharp({ create: { width: 4, height: 3, channels: 3, background: "white" } })[format]().toBuffer();

test("the bytes decide the type: PDF, JPEG, PNG, WebP and HEIC are recognised; SVG and HTML are not", async () => {
  assert.equal(sniffMime(pdf), "application/pdf");
  assert.equal(sniffMime(await tiny("png")), "image/png");
  assert.equal(sniffMime(await tiny("jpeg")), "image/jpeg");
  assert.equal(sniffMime(await tiny("webp")), "image/webp");
  assert.equal(sniffMime(heic), "image/heic");
  for (const b of [svg, html, Buffer.from("GIF89a"), Buffer.alloc(0)]) assert.equal(sniffMime(b), null);
});

test("SVG and HTML are never inline, whatever the row says: attachment, octet-stream, sandboxed", () => {
  for (const bytes of [svg, html]) {
    const h = userFileHeaders(bytes, { fileName: "evil.svg", cacheControl: "private, no-store" });
    assert.equal(h["content-type"], "application/octet-stream");
    assert.match(h["content-disposition"], /^attachment;/);
    assert.equal(h["content-security-policy"], USER_FILE_CSP);
    assert.match(h["content-security-policy"], /^sandbox;/);
    assert.match(h["content-security-policy"], /default-src 'none'/);
    assert.equal(h["x-content-type-options"], "nosniff");
    assert.equal(h["cross-origin-resource-policy"], "same-origin");
  }
});

test("images on the exact list render inline with their sniffed type, still sandboxed", async () => {
  for (const format of ["png", "jpeg", "webp"] as const) {
    const h = userFileHeaders(await tiny(format), { fileName: "scan", cacheControl: "private, no-store" });
    assert.equal(h["content-type"], `image/${format}`);
    assert.match(h["content-disposition"], /^inline;/);
    assert.match(h["content-security-policy"], /^sandbox;/);
    assert.equal(h["cross-origin-resource-policy"], "same-origin");
  }
  // A PNG declared (or stored) as anything else is still served as a PNG.
  assert.equal(userFileHeaders(await tiny("png"), { cacheControl: "x" })["content-type"], "image/png");
});

test("a PDF renders inline without sandbox (Chrome's viewer needs it), framed only by our own pages", () => {
  const h = userFileHeaders(pdf, { fileName: "Registration.pdf", cacheControl: "private" });
  assert.equal(h["content-type"], "application/pdf");
  assert.match(h["content-disposition"], /^inline;/);
  assert.doesNotMatch(h["content-security-policy"], /sandbox/);
  assert.match(h["content-security-policy"], /frame-ancestors 'self'/);
  assert.equal(h["x-frame-options"], "SAMEORIGIN");
  assert.equal(h["x-content-type-options"], "nosniff");
  assert.equal(h["cross-origin-resource-policy"], "same-origin");
});

test("?download and HEIC are attachments; a downloaded PDF is sandboxed like everything else", () => {
  const d = userFileHeaders(pdf, { download: true, cacheControl: "private" });
  assert.match(d["content-disposition"], /^attachment;/);
  assert.match(d["content-security-policy"], /^sandbox;/);
  assert.equal(d["x-frame-options"], undefined);
  const h = userFileHeaders(heic, { cacheControl: "private" });
  assert.equal(h["content-type"], "image/heic");
  assert.match(h["content-disposition"], /^attachment;/);
});

test("file names can't break the header: quotes, line breaks and non-ASCII are handled", async () => {
  assert.equal(dispositionFilename('a"b\r\nc\\d.pdf'), `filename="abcd.pdf"; filename*=UTF-8''abcd.pdf`);
  assert.equal(dispositionFilename("Zulassung Ü.pdf"), `filename="Zulassung _.pdf"; filename*=UTF-8''Zulassung%20%C3%9C.pdf`);
  assert.equal(dispositionFilename(""), `filename="file"; filename*=UTF-8''file`);
  const res = userFileResponse(pdf, { fileName: "Bescheinigung für N734DM.pdf", cacheControl: "private" });
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), pdf);
});

test("upload: SVG or HTML declared as PNG is refused (415), real files of the declared type pass", async () => {
  assert.equal(documentUploadProblem(svg, "image/png")?.status, 415);
  assert.equal(documentUploadProblem(html, "application/pdf")?.status, 415);
  assert.equal(documentUploadProblem(await tiny("jpeg"), "image/png")?.status, 415);
  assert.equal(documentUploadProblem(svg, "image/svg+xml")?.status, 415);
  assert.equal(documentUploadProblem(pdf, "application/pdf"), null);
  assert.equal(documentUploadProblem(await tiny("webp"), "image/webp"), null);
});

test("a PDF with bytes before its header is still a PDF, but only ever a sandboxed download", () => {
  const prefixed = Buffer.concat([Buffer.from("X-Scanner: gateway\r\n\r\n"), pdf]);
  assert.equal(pdfHeaderOffset(pdf), 0);
  assert.equal(pdfHeaderOffset(prefixed), 22);
  assert.equal(sniffMime(prefixed), "application/pdf");
  assert.equal(documentUploadProblem(prefixed, "application/pdf"), null);
  const h = userFileHeaders(prefixed, { fileName: "scan.pdf", cacheControl: "private" });
  assert.equal(h["content-type"], "application/pdf");
  assert.match(h["content-disposition"], /^attachment;/);
  assert.equal(h["content-security-policy"], USER_FILE_CSP);
  assert.equal(h["x-frame-options"], undefined);
  // HTML that mentions %PDF- is never inline, and a header past the reader's 1024-byte window doesn't count.
  const polyglot = Buffer.from("<html><script>alert(1)</script>%PDF-1.7");
  assert.match(userFileHeaders(polyglot, { cacheControl: "x" })["content-disposition"], /^attachment;/);
  assert.equal(sniffMime(Buffer.concat([Buffer.alloc(1020, 0x20), Buffer.from("%PDF-1.7")])), null);
});

test("a restored archive's mime_type is normalized to the four the database accepts, else null", () => {
  assert.equal(allowedDocumentMime("IMAGE/PNG"), "image/png");
  assert.equal(allowedDocumentMime("application/pdf; charset=binary"), "application/pdf");
  for (const v of ["image/svg+xml", "text/html", "image/heic", "", null, 7]) assert.equal(allowedDocumentMime(v), null);
});

// --- Every route that returns stored user bytes goes through userFileResponse ---------------------------------------

const app = fileURLToPath(new URL("../src/app/", import.meta.url));
function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? routes(p) : name === "route.ts" ? [p] : [];
  });
}
const SERVING = [
  "api/document/[id]/route.ts",
  "api/page/[pageId]/image/route.ts",
  "api/aircraft/[id]/squawk-photos/[photoId]/route.ts",
  "api/aircraft/[id]/inbox/[item]/file/route.ts",
  "api/aircraft/[id]/blob/route.ts",
  "(v1)/r/[token]/doc/[docId]/route.ts",
  "(v1)/r/[token]/page/[pageId]/route.ts",
  "(v1)/m/[token]/photo/[photoId]/route.ts",
];

test("every user-file route serves through userFileResponse and sets no content type of its own", () => {
  for (const r of SERVING) {
    const src = readFileSync(join(app, r), "utf8");
    assert.match(src, /userFileResponse\(/, r);
    assert.doesNotMatch(src, /["']content-type["']\s*:/i, r);
    assert.doesNotMatch(src, /mime_type\s*\|\|/, r);
  }
});

test("no route returns stored blob bytes in a hand-built Response", () => {
  const offenders = routes(app).filter((p) => {
    const src = readFileSync(p, "utf8");
    return /getBlob/.test(src) && /new Response\(\s*new Uint8Array\(/.test(src);
  });
  assert.deepEqual(offenders, []);
});

// --- Every upload route checks the bytes before it stores them -----------------------------------------------------

/** The source offset of the first match, failing the test (with the route name) when there is none. */
function at(src: string, re: RegExp, what: string): number {
  const m = re.exec(src);
  assert.ok(m, what);
  return m.index;
}

test("the Vault upload refuses mismatched bytes with the helper's 415 before anything is stored", () => {
  const r = "api/aircraft/[id]/documents/route.ts";
  const src = readFileSync(join(app, r), "utf8");
  const check = at(src, /const problem = documentUploadProblem\(body, input\.mime\);/, `${r}: documentUploadProblem`);
  const refuse = at(src, /if \(problem\) return NextResponse\.json\(\{ error: problem\.error \}, \{ status: problem\.status \}\);/, `${r}: refusal`);
  const store = at(src, /putBlob\(path, body,/, `${r}: putBlob of the checked bytes`);
  assert.ok(check < refuse && refuse < store, `${r}: the check and the refusal come before putBlob`);
});

test("page capture gates the scan through assertImageBytes before putBlob, and refuses with the guard's status", () => {
  const r = "api/aircraft/[id]/capture/route.ts";
  const src = readFileSync(join(app, r), "utf8");
  const check = at(src, /assertImageBytes\(input\.image\);/, `${r}: assertImageBytes on the scan`);
  const refuse = at(src, /status: e\.status/, `${r}: ImageGuardError status`);
  const store = at(src, /putBlob\(path, input\.image,/, `${r}: putBlob of the scan`);
  assert.ok(check < refuse && refuse < store, `${r}: the gate comes before putBlob`);
  assert.ok(at(src, /assertImageBytes\(input\.thumb\)/, `${r}: thumbnail gate`) < at(src, /putBlob\(thumbPath, input\.thumb,/, `${r}: thumb putBlob`));
});

test("blob uploads store the sniffed type, and photo kinds must really be photos", () => {
  const r = "api/aircraft/[id]/blob/route.ts";
  const src = readFileSync(join(app, r), "utf8");
  const sniff = at(src, /const sniffed = sniffMime\(bytes\);/, `${r}: sniffMime`);
  const photo = at(src, /!sniffed \|\| !PHOTO_TYPES\.includes\(sniffed\)\)\s*return NextResponse\.json\([^\n]*\{ status: 415 \}/, `${r}: photo check`);
  const store = at(src, /putBlob\(path, bytes, \{\s*contentType: sniffed \?\? "application\/octet-stream"/, `${r}: stored type is the sniffed one`);
  assert.ok(sniff < photo && photo < store, `${r}: sniff and photo check come before putBlob`);
  assert.doesNotMatch(src, /contentType: file\.type/, `${r}: never stores the declared type`);
});
