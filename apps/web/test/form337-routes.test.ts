import "./helpers/route-harness";
import { registerHooks } from "node:module";
import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setCookies } from "./helpers/route-harness";
import { A, IDS, USERS, buildWorld } from "./helpers/authz-world";
import type { FakeSupabase } from "./helpers/fake-supabase";

// Queueing is real; Next's post-response lifecycle is captured instead of spending AI allowance in unit tests.
const callbacks: (() => Promise<void>)[] = [];
(globalThis as Record<string, unknown>).__form337After = callbacks;
registerHooks({
  resolve(s, c, next) { return s === "next/server" ? { url: "mtl-fake:form337-next", format: "commonjs", shortCircuit: true } : next(s, c); },
  load(url, c, next) {
    return url === "mtl-fake:form337-next" ? { format: "commonjs", shortCircuit: true,
      source: 'module.exports = {...require("next/server.js"), after: callback => globalThis.__form337After.push(callback)};' } : next(url, c);
  },
});
let GET: typeof import("../src/app/api/document/[id]/analysis/route").GET;
let POST: typeof import("../src/app/api/document/[id]/analysis/route").POST;
let backfill: typeof import("../src/app/api/aircraft/[id]/documents/analyze/route").POST;
let review: typeof import("../src/app/api/document/[id]/analysis/review/route").POST;
before(async () => { ({ POST: backfill } = await import("../src/app/api/aircraft/[id]/documents/analyze/route")); ({ GET, POST } = await import("../src/app/api/document/[id]/analysis/route")); ({ POST: review } = await import("../src/app/api/document/[id]/analysis/review/route")); });
let db: FakeSupabase;
const analysisId = "c0000000-0000-4000-8000-000000000001";
const ctx = { params: Promise.resolve({ id: IDS.document }) };
const req = (body?: unknown, user: keyof typeof USERS | null = "owner") => new Request("http://localhost/api/document/" + IDS.document + "/analysis", {
  method: body === undefined ? "GET" : "POST", headers: { ...(user ? { authorization: `Bearer ${USERS[user].token}` } : {}), "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
beforeEach(() => { db = buildWorld(); db.install(); setCookies([]); callbacks.length = 0; });
afterEach(() => { db.uninstall(); setCookies([]); });

test("document read routes require authentication and do not expose another aircraft's source", async () => {
  assert.equal((await GET(req(undefined, null), ctx)).status, 401);
  assert.equal((await POST(req({ action: "start" }, null), ctx)).status, 401);
  assert.equal((await review(req({ revision: 1, reviews: [{}] }, null), ctx)).status, 401);
  assert.equal((await GET(req(undefined, "outsider"), ctx)).status, 404);
  assert.equal(callbacks.length, 0);
});

test("document reads reject malformed actions and grouping before the database queue", async () => {
  for (const body of [{ action: "erase" }, { revision: 0 }, { documents: ["not-a-uuid"] }, { documents: Array(21).fill(IDS.document) }]) {
    assert.equal((await POST(req(body), ctx)).status, 400);
  }
  assert.equal(db.rpcCalls.some(c => c.fn === "queue_document_analysis"), false);
  assert.equal(db.writes.length, 0);
});

test("queue refusal and stale revision map to actionable HTTP errors without starting a worker", async () => {
  for (const [code, status] of [["42501", 403], ["40001", 409], ["P0002", 404]] as const) {
    db.rpc.queue_document_analysis = () => ({ error: { code, message: "sensitive DB detail" } });
    const response = await POST(req({ action: "reread", revision: 1 }, "viewer"), ctx);
    assert.equal(response.status, status); assert.doesNotMatch(await response.text(), /sensitive DB detail/);
  }
  assert.equal(callbacks.length, 0); assert.equal(db.writes.length, 0);
});

test("successful queue schedules exactly one post-response worker and leaves original document untouched", async () => {
  const original = structuredClone(db.tables.document);
  db.rpc.queue_document_analysis = (args) => ({ data: { id: analysisId, state: "queued", revision: 1, source_document_ids: args.p_documents } });
  const response = await POST(req({ action: "start", documents: [IDS.document] }), ctx);
  assert.equal(response.status, 202); assert.equal(callbacks.length, 1);
  assert.deepEqual(db.rpcCalls.find(c => c.fn === "queue_document_analysis")?.args, { p_document: IDS.document, p_documents: [IDS.document], p_action: "start" });
  assert.deepEqual(db.tables.document, original); assert.equal(db.writes.length, 0);
});

test("review rejects malformed batches before writes and preserves original files on revision conflict", async () => {
  for (const body of [{ revision: 0, reviews: [{}] }, { revision: 1, reviews: [] }, { revision: 1, reviews: Array(101).fill({}) }]) assert.equal((await review(req(body), ctx)).status, 400);
  db.insert("document_analysis", { id: analysisId, aircraft_id: A, source_document_ids: [IDS.document], created_at: "2026-01-01" });
  db.rpc.review_document_analysis = () => ({ error: { code: "40001", message: "stale read" } });
  const original = structuredClone(db.tables.document);
  assert.equal((await review(req({ revision: 1, reviews: [{ finding_id: "f", decision: "accept" }] }), ctx)).status, 409);
  assert.equal(db.rpcCalls.some(c => c.fn === "review_document_analysis"), true, "the stale conflict must come from review RPC, not a missing fixture");
  assert.deepEqual(db.tables.document, original); assert.equal(db.writes.length, 0);
});

test("bulk discovery includes Other PDFs and images without changing original categories", async () => {
  const otherPdf = "c0000000-0000-4000-8000-000000000011";
  const otherImage = "c0000000-0000-4000-8000-000000000012";
  const manual = "c0000000-0000-4000-8000-000000000013";
  const unsupported = "c0000000-0000-4000-8000-000000000014";
  const form = "c0000000-0000-4000-8000-000000000015";
  db.insert("document",
    { id: otherPdf, aircraft_id: A, type: "other", mime_type: "application/pdf", size_bytes: 100 },
    { id: otherImage, aircraft_id: A, type: "other", mime_type: "image/jpeg", size_bytes: 200 },
    { id: manual, aircraft_id: A, type: "ica", mime_type: "application/pdf", size_bytes: 100 },
    { id: unsupported, aircraft_id: A, type: "other", mime_type: "application/octet-stream", size_bytes: 100 },
    { id: form, aircraft_id: A, type: "form_337", mime_type: "application/pdf", size_bytes: 100 });
  const originals = structuredClone(db.tables.document);
  db.rpc.queue_document_analysis = (args) => ({ data: { id: analysisId, state: "queued", source_document_ids: args.p_documents } });
  const response = await backfill(req({}), { params: Promise.resolve({ id: A }) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { queued: 3, remaining: 0 });
  assert.deepEqual(db.rpcCalls.find(c => c.fn === "queue_document_analysis")?.args.p_documents, [otherPdf, otherImage, form]);
  assert.equal(callbacks.length, 1);
  assert.deepEqual(db.tables.document, originals);
  assert.equal(db.writes.length, 0);
});
