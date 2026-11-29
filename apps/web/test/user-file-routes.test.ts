// TST-04 (SEC-03 and SEC-04 through the real handlers): user-file.test.ts and image-guard.test.ts test the helpers and
// read the route sources; this suite runs the routes. A signed-in owner serves stored bytes whose row and storage type
// lie (script stored as an image, HTML as a page scan), and uploads SVG, HTML, a PNG decompression bomb and the wrong
// format through every upload route. Nothing may render inline, and a refused upload stores nothing.
import "./helpers/route-harness";
import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { sessionCookie, setCookies } from "./helpers/route-harness";
import { A, IDS, USERS, buildWorld } from "./helpers/authz-world";
import type { FakeSupabase } from "./helpers/fake-supabase";
import { GET as documentGet } from "../src/app/api/document/[id]/route";
import { GET as pageImageGet } from "../src/app/api/page/[pageId]/image/route";
import { GET as squawkPhotoGet } from "../src/app/api/aircraft/[id]/squawk-photos/[photoId]/route";
import { GET as inboxFileGet } from "../src/app/api/aircraft/[id]/inbox/[item]/file/route";
import { GET as blobGet, POST as blobPost } from "../src/app/api/aircraft/[id]/blob/route";
import { POST as capturePost } from "../src/app/api/aircraft/[id]/capture/route";
import { POST as documentsPost } from "../src/app/api/aircraft/[id]/documents/route";
import { POST as inboxPost } from "../src/app/api/aircraft/[id]/inbox/route";
import { POST as inboxPagesPost } from "../src/app/api/aircraft/[id]/inbox/[item]/pages/route";

const enc = (s: string) => new TextEncoder().encode(s);
const SVG = enc('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(document.domain)</script></svg>');
const HTML = enc("<!doctype html><script>alert(1)</script>");
const PDF = readFileSync(new URL("../e2e/fixtures/blank.pdf", import.meta.url));
let JPEG: Buffer;
before(async () => { JPEG = await sharp({ create: { width: 4, height: 3, channels: 3, background: "white" } }).jpeg().toBuffer(); });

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
/** A 16384 x 16384 PNG header (268 MP) over a tiny IDAT: the gate must refuse it on the header alone. */
function pngBomb(side = 16384): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(side, 0);
  ihdr.writeUInt32BE(side, 4);
  ihdr[8] = 1;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.alloc(64))), chunk("IEND", Buffer.alloc(0))]);
}
const smallPng = () => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(4, 0);
  ihdr.writeUInt32BE(3, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.alloc(3 * 13))), chunk("IEND", Buffer.alloc(0))]);
};

let db: FakeSupabase;
beforeEach(() => {
  process.env.NEXT_PUBLIC_SITE_URL = "http://localhost:3000";
  db = buildWorld();
  db.install();
  setCookies([sessionCookie(USERS.owner)]);
});
afterEach(() => {
  db.uninstall();
  setCookies([]);
});

type Body = { json: unknown } | { form: Record<string, string | File> };
function request(path: string, method = "GET", body?: Body) {
  const headers = new Headers({ authorization: `Bearer ${USERS.owner.token}`, origin: "http://localhost:3000" });
  let payload: BodyInit | undefined;
  if (body && "json" in body) { payload = JSON.stringify(body.json); headers.set("content-type", "application/json"); }
  else if (body) { const fd = new FormData(); for (const [k, v] of Object.entries(body.form)) fd.set(k, v); payload = fd; }
  return new NextRequest(`http://localhost:3000${path}`, { method, headers, body: payload });
}
const ctx = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
const file = (bytes: Uint8Array, type: string, name: string) => new File([bytes as BlobPart], name, { type });
/** Everything a refused upload might have written: a blob, a signed upload, or a row on A. */
const stored = () => db.writes.filter((w) => w.table === "storage.objects" || w.rows.some((r) => r.aircraft_id === A)).map((w) => `${w.op} ${w.table}`);

function assertDownloadOnly(res: Response, label: string) {
  assert.equal(res.status, 200, `${label}: status`);
  assert.equal(res.headers.get("content-type"), "application/octet-stream", `${label}: type from the bytes`);
  assert.match(res.headers.get("content-disposition") ?? "", /^attachment;/, `${label}: never inline`);
  assert.match(res.headers.get("content-security-policy") ?? "", /^sandbox;/, `${label}: sandboxed`);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff", `${label}: nosniff`);
  assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin", `${label}: CORP`);
}

// ---------------------------------------------------------------- serving

test("a Vault document stored as image/svg+xml over script bytes downloads as octet-stream", async () => {
  Object.assign(db.tables.document.find((d) => d.id === IDS.document)!, { mime_type: "image/svg+xml", file_name: "photo.svg" });
  db.blobs.set(`${A}/docs/d1.pdf`, SVG);
  assertDownloadOnly(await documentGet(request(`/api/document/${IDS.document}`), ctx({ id: IDS.document })), "document");
});

test("a page scan whose stored bytes are HTML downloads as octet-stream; a real JPEG still renders inline", async () => {
  db.blobs.set(`${A}/pages/p1.jpg`, HTML);
  assertDownloadOnly(await pageImageGet(request(`/api/page/${IDS.page}/image`), ctx({ pageId: IDS.page })), "page image");
  db.blobs.set(`${A}/pages/p1.jpg`, JPEG);
  const ok = await pageImageGet(request(`/api/page/${IDS.page}/image`), ctx({ pageId: IDS.page }));
  assert.equal(ok.headers.get("content-type"), "image/jpeg");
  assert.match(ok.headers.get("content-disposition") ?? "", /^inline;/);
  assert.match(ok.headers.get("content-security-policy") ?? "", /^sandbox;/, "an inline image is still sandboxed");
});

test("a squawk photo whose bytes are SVG downloads as octet-stream (thumbnail too)", async () => {
  db.blobs.set(`${A}/squawks/sp1.jpg`, SVG);
  db.blobs.set(`${A}/squawks/sp1-t.jpg`, SVG);
  for (const q of ["", "?thumb"])
    assertDownloadOnly(await squawkPhotoGet(request(`/api/aircraft/${A}/squawk-photos/${IDS.photo}${q}`), ctx({ id: A, photoId: IDS.photo })), `photo${q}`);
});

test("owner-private inbox originals and backup blob reads are always downloads, even a real PDF", async () => {
  db.blobs.set(`${A}/inbox/i1.pdf`, PDF);
  const inbox = await inboxFileGet(request(`/api/aircraft/${A}/inbox/${IDS.inbox}/file`), ctx({ id: A, item: IDS.inbox }));
  assert.equal(inbox.status, 200);
  assert.equal(inbox.headers.get("content-type"), "application/pdf");
  assert.match(inbox.headers.get("content-disposition") ?? "", /^attachment;/);
  assert.match(inbox.headers.get("content-security-policy") ?? "", /^sandbox;/);
  db.blobs.set(`${A}/docs/d1.pdf`, HTML);
  assertDownloadOnly(await blobGet(request(`/api/aircraft/${A}/blob?path=${encodeURIComponent(`${A}/docs/d1.pdf`)}`), ctx({ id: A })), "blob");
});

// ---------------------------------------------------------------- uploads

test("capture: SVG bytes sent as a page JPEG are refused with 415 and nothing is stored", async () => {
  const body = { form: { image: file(SVG, "image/jpeg", "p.jpg"), logbookId: IDS.logbook, pageId: "c0000000-0000-4000-8000-000000000101" } };
  const res = await capturePost(request(`/api/aircraft/${A}/capture`, "POST", body), ctx({ id: A }));
  assert.equal(res.status, 415);
  assert.deepEqual(stored(), []);
});

test("capture: a 16k x 16k PNG bomb is refused with 413 from its header, before any decode, and nothing is stored", async () => {
  const body = { json: { image: pngBomb().toString("base64"), logbookId: IDS.logbook, pageId: "c0000000-0000-4000-8000-000000000102" } };
  const res = await capturePost(request(`/api/aircraft/${A}/capture`, "POST", body), ctx({ id: A }));
  assert.equal(res.status, 413);
  assert.deepEqual(stored(), []);
});

test("capture: a real image is accepted, so the refusals above are the gate and not the route", async () => {
  const body = { json: { image: Buffer.from(JPEG).toString("base64"), logbookId: IDS.logbook, pageId: "c0000000-0000-4000-8000-000000000103" } };
  const res = await capturePost(request(`/api/aircraft/${A}/capture`, "POST", body), ctx({ id: A }));
  assert.ok(res.status < 300, `expected success, got ${res.status} ${await res.text()}`);
  assert.ok(stored().includes("put storage.objects"));
});

test("Vault upload: SVG declared as image/png and HTML declared as a PDF are refused with 415, nothing stored", async () => {
  for (const [bytes, type, name] of [[SVG, "image/png", "scan.png"], [HTML, "application/pdf", "form.pdf"], [SVG, "image/svg+xml", "logo.svg"]] as const) {
    const res = await documentsPost(request(`/api/aircraft/${A}/documents`, "POST", { form: { file: file(bytes, type, name), title: "x" } }), ctx({ id: A }));
    assert.equal(res.status, 415, `${name} as ${type}`);
  }
  assert.deepEqual(stored(), []);
});

test("inbox upload: SVG, a bomb, HTML or a PNG declared as something else are refused, nothing stored", async () => {
  const realPng = await sharp({ create: { width: 4, height: 3, channels: 3, background: "white" } }).png().toBuffer();
  // The last case is a real image under the wrong declared type: the row's mime_type must match the bytes.
  for (const [bytes, type] of [[SVG, "image/png"], [pngBomb(), "image/png"], [HTML, "application/pdf"], [realPng, "image/jpeg"]] as const) {
    const res = await inboxPost(request(`/api/aircraft/${A}/inbox`, "POST", { form: { file: file(bytes, type, "upload"), id: "c0000000-0000-4000-8000-000000000104" } }), ctx({ id: A }));
    assert.ok(res.status >= 400 && res.status < 500, `${type}: expected a 4xx, got ${res.status}`);
  }
  assert.deepEqual(stored(), []);
});

test("inbox rendered pages: only JPEG is staged; a PNG or SVG page is refused and nothing is stored", async () => {
  for (const bytes of [smallPng(), Buffer.from(SVG)]) {
    const res = await inboxPagesPost(request(`/api/aircraft/${A}/inbox/${IDS.inbox}/pages`, "POST", { json: { image: bytes.toString("base64"), index: 1 } }), ctx({ id: A, item: IDS.inbox }));
    assert.ok(res.status >= 400 && res.status < 500, `expected a 4xx, got ${res.status}`);
    assert.match(await res.text(), /must be JPEG/);
  }
  assert.deepEqual(stored(), []);
});

test("blob upload: a squawk photo must really be a photo; SVG is refused with 415", async () => {
  const res = await blobPost(request(`/api/aircraft/${A}/blob`, "POST", { form: { file: file(SVG, "image/jpeg", "p.jpg"), path: `${A}/squawks/new.jpg`, kind: "squawk_photo" } }), ctx({ id: A }));
  assert.equal(res.status, 415, await res.text());
  assert.deepEqual(stored(), []);
});

// ---------------------------------------------------------------- the one door to sharp

test("only lib/images/guard.ts imports sharp (Semgrep's sharp rule, also enforced in the web check job)", () => {
  const src = fileURLToPath(new URL("../src", import.meta.url));
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|mts|js|mjs)$/.test(n) ? [p] : [];
  });
  const offenders = walk(src).filter((p) => /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']sharp["']/.test(readFileSync(p, "utf8")))
    .map((p) => relative(src, p).split(sep).join("/"));
  assert.deepEqual(offenders, ["lib/images/guard.ts"]);
});
