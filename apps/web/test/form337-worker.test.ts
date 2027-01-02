import { registerHooks } from "node:module";
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ReaderDeadlineError, currentReaderExecution } from "../src/lib/extraction/readerExecution";

type Row = Record<string, unknown>;
let writeError: string | null = null;
const job = { id: "job", revision: 3, aircraft_id: "aircraft", source_document_ids: ["document"], created_by: "owner", attempts: 0 };
let state: { nextTryAt: number; backgroundLease: string | null; documentClaims: number; backgroundReleases: Row[]; docs: Row[]; owner: string; bytes: Buffer; gate: Row; claim: unknown; reserve: string | null; reads: number; reservations: number; released: (string | null)[]; completed: Row[]; updates: Row[]; revokeDuringRead: boolean; failure: string | Error | null };
function query(table: string) {
  let patch: Row | null = null;
  let cutoff: number | undefined;
  const result = () => ({ data: table === "document_analysis" ? (cutoff == null || state.nextTryAt <= cutoff ? [job] : []) : table === "document" ? state.docs : [], error: patch && writeError ? { message: writeError } : null });
  const q = {
    select: () => q, in: () => q, or: () => q, lte: (column: string, value: string) => { if (table === "document_analysis" && column === "next_try_at") cutoff = Date.parse(value); return q; }, order: () => q, limit: () => q, eq: () => q,
    update: (value: Row) => { patch = value; return q; },
    maybeSingle: async () => ({ data: table === "aircraft" ? { owner_id: state.owner } : null, error: null }),
    then: (resolve: (value: { data: unknown; error: { message: string } | null }) => unknown) => {
      if (patch) {
        state.updates.push({ table, ...patch });
        if (typeof patch.next_try_at === "string") state.nextTryAt = Date.parse(patch.next_try_at);
      }
      return Promise.resolve(result()).then(resolve);
    },
  };
  return q;
}
const svc = { from: query, auth: { admin: { getUserById: async () => ({ data: { user: { email: "owner@example.test" } } }) } },
  rpc: async (name: string, args: Row) => {
    if (name === "claim_background_job") { assert.equal(args.p_key, "document-reader"); return { data: state.backgroundLease, error: null }; }
    if (name === "release_background_job") { state.backgroundReleases.push(args); return { data: null, error: null }; }
    if (name === "claim_document_analysis") { state.documentClaims++; return { data: state.claim, error: null }; }
    state.completed.push(args);
    return { data: { ...job, state: args.p_error ? "failed" : "ready" }, error: null };
  } };
const modules = {
  service: { createServiceClient: () => svc },
  storage: { getBlob: async () => ({ data: state.bytes }) },
  context: { prepareAi: async () => state.gate, reserveAiCall: async () => { state.reservations++; return state.reserve; }, releaseAiReservation: async (id: string | null) => { state.released.push(id); },
    runWithAiContext: async (_options: unknown, action: () => Promise<unknown>) => action(), logAiUsage: async () => {}, lastAiModel: () => "fixture-model" },
  reader: { FORM337_SCHEMA_VERSION: 1, countForm337Pages: async () => 1, extractForm337Sources: async () => {
    assert.ok(currentReaderExecution(), "post-response reads need the same bounded execution as cron");
    state.reads++; if (state.revokeDuringRead) state.owner = "other"; if (state.failure) throw state.failure instanceof Error ? state.failure : new Error(state.failure);
    return { schema_version: 1, page_count: 1, forms: [], warnings: [] };
  }, flattenForm337: () => ({ findings: [] }) },
};
(globalThis as Record<string, unknown>).__form337WorkerModules = modules;
registerHooks({
  resolve(s, c, next) {
    const name = c.parentURL?.endsWith("/documentQueue.ts") ? ({ "@/lib/supabase/service": "service", "@/lib/storage": "storage", "./aiContext": "context", "./form337": "reader" } as Record<string, string>)[s] : null;
    return name ? { url: `mtl-fake:form337-worker-${name}`, format: "commonjs", shortCircuit: true } : next(s, c);
  },
  load(url, c, next) {
    const prefix = "mtl-fake:form337-worker-";
    return url.startsWith(prefix) ? { format: "commonjs", shortCircuit: true, source: `module.exports = globalThis.__form337WorkerModules[${JSON.stringify(url.slice(prefix.length))}];` } : next(url, c);
  },
});
let readQueuedDocuments: typeof import("../src/lib/extraction/documentQueue").readQueuedDocuments;
before(async () => { ({ readQueuedDocuments } = await import("../src/lib/extraction/documentQueue")); });
beforeEach(() => {
  job.attempts = 0; writeError = null;
  state = { nextTryAt: Date.now(), backgroundLease: "background-lease", documentClaims: 0, backgroundReleases: [], docs: [{ id: "document", aircraft_id: "aircraft", storage_path: "aircraft/docs/document.pdf", size_bytes: 100 }], owner: "owner", bytes: Buffer.from("%PDF-1.4"), gate: { provider: "anthropic", apiKey: "fixture", ownKey: true }, claim: { lease_token: "lease" }, reserve: "reservation", reads: 0, reservations: 0, released: [], completed: [], updates: [], revokeDuringRead: false, failure: null };
});

test("document worker publishes a leased result with source hash, page map and model provenance", async () => {
  const originals = structuredClone(state.docs);
  assert.deepEqual(await readQueuedDocuments(), { read: 1, failed: 0, waiting: 0 });
  const saved = state.completed[0];
  assert.equal(saved.p_revision, 3); assert.equal(saved.p_lease, "lease"); assert.match(String(saved.p_source_hash), /^[a-f0-9]{64}$/);
  assert.equal(saved.p_ai_model, "fixture-model"); assert.equal(saved.p_ai_prompt_version, "form337@1");
  assert.deepEqual((saved.p_result as Row).source_pages, [{ document_id: "document", page: 1 }]);
  assert.deepEqual(state.released, ["reservation"]); assert.deepEqual(state.docs, originals);
  assert.deepEqual(state.backgroundReleases, [{ p_key: "document-reader", p_token: "background-lease" }]);
});
test("document worker skips another worker's lease without spending or altering originals", async () => {
  state.claim = null;
  assert.deepEqual(await readQueuedDocuments(), { read: 0, failed: 0, waiting: 0 });
  assert.equal(state.reservations, 0); assert.equal(state.completed.length, 0);
});
test("document worker rejects missing sources or unsupported bytes before reserving AI", async () => {
  state.docs = [];
  assert.equal((await readQueuedDocuments()).failed, 1); assert.equal(state.reservations, 0);
  state.docs = [{ id: "document", storage_path: "aircraft/docs/document.pdf" }]; state.bytes = Buffer.from("<html>not a PDF</html>");
  assert.equal((await readQueuedDocuments()).failed, 1); assert.equal(state.reservations, 0); assert.equal(state.reads, 0);
});
test("document worker parks allowance waits without a provider call or changing source files", async () => {
  state.gate = { error: "Allowance exhausted", status: 429 };
  assert.deepEqual(await readQueuedDocuments(), { read: 0, failed: 0, waiting: 1 });
  assert.equal(state.reservations, 0); assert.equal(state.reads, 0); assert.equal(state.completed.length, 0);
  assert.equal(state.updates[0].state, "queued"); assert.equal(state.updates[0].lease_token, null);
});
test("document worker rechecks edit access before spending and again before publishing", async () => {
  state.owner = "other";
  assert.equal((await readQueuedDocuments()).failed, 1); assert.equal(state.reservations, 0);
  state.owner = "owner"; state.completed = []; state.revokeDuringRead = true;
  assert.equal((await readQueuedDocuments()).failed, 1); assert.equal(state.reads, 1);
  assert.ok(state.completed.every(c => c.p_error && !c.p_result));
  assert.deepEqual(state.released.slice(-1), ["reservation"]);
});
test("document worker does not store raw provider response text on reading failures", async () => {
  state.failure = "provider 400: PRIVATE scanned owner address";
  assert.equal((await readQueuedDocuments()).failed, 1);
  assert.doesNotMatch(String(state.completed[0].p_error), /PRIVATE/);
  assert.deepEqual(state.released, ["reservation"]);
});

test("document worker skips a busy global reader without claiming files or spending AI allowance", async () => {
  state.backgroundLease = null;
  assert.deepEqual(await readQueuedDocuments(90_000, "job"), { read: 0, failed: 0, waiting: 0 });
  assert.equal(state.documentClaims, 0);
  assert.equal(state.reads, 0);
  assert.equal(state.reservations, 0);
  assert.equal(state.completed.length, 0);
  assert.deepEqual(state.backgroundReleases, []);
});

test("document worker preserves actionable unlock and split-file guidance", async () => {
  for (const message of [
    "This PDF is password protected. Upload an unlocked copy; the original is unchanged.",
    "This document needs to be split into smaller files before reading. The original files are unchanged.",
    "Read at most 50 pages in one group; split larger documents first. The original files are unchanged.",
  ]) {
    state.failure = message; state.completed = [];
    assert.equal((await readQueuedDocuments()).failed, 1);
    assert.equal(state.completed[0].p_error, message);
  }
});


test("a targeted document read uses the database claim clock and still respects its retry fence", async () => {
  state.nextTryAt = Date.now() + 1_000;
  assert.deepEqual(await readQueuedDocuments(90_000, "job"), { read: 1, failed: 0, waiting: 0 });
  assert.equal(state.documentClaims, 1);
  assert.equal(state.reads, 1);
  state.claim = null;
  assert.deepEqual(await readQueuedDocuments(90_000, "job"), { read: 0, failed: 0, waiting: 0 });
  assert.equal(state.documentClaims, 2);
  assert.equal(state.reads, 1);
  assert.equal(state.reservations, 1);
});


test("document cancellation defers a paid attempt without reporting an unreadable PDF", async () => {
  state.failure = new ReaderDeadlineError();
  assert.deepEqual(await readQueuedDocuments(), { read: 0, failed: 0, waiting: 1 });
  assert.equal(state.reads, 1);
  assert.equal(state.completed.length, 0);
  assert.equal(state.updates[0].state, "queued");
  assert.equal(state.updates[0].lease_token, null);
  assert.equal(state.updates[0].error, null);
  assert.ok(state.nextTryAt >= Date.now() + 295_000);
  await readQueuedDocuments();
  assert.equal(state.reads, 1, "deferred document must not spend again on the next poll");
  assert.deepEqual(state.released, ["reservation"]);
});

test("the third cancelled document attempt becomes terminal", async () => {
  job.attempts = 2;
  state.failure = new ReaderDeadlineError();
  assert.deepEqual(await readQueuedDocuments(), { read: 0, failed: 1, waiting: 0 });
  assert.equal(state.updates[0].state, "failed");
  assert.match(String(state.updates[0].error), /timed out/);
  assert.equal(state.completed.length, 0);
  assert.equal(state.reads, 1);
});


test("document cancellation persistence errors remain observable", async () => {
  state.failure = new ReaderDeadlineError(); writeError = "database unavailable";
  await assert.rejects(readQueuedDocuments(), /Could not save document reader state: database unavailable/);
  assert.deepEqual(state.released, ["reservation"]);
  assert.equal(state.completed.length, 0);
});
