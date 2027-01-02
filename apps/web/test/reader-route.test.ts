import { registerHooks } from "node:module";
import { before, beforeEach, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { READER_ADMISSION_MS, READER_UPSTREAM_MS, ReaderDeadlineError, currentReaderExecution } from "../src/lib/extraction/readerExecution";

let first = "documents";
let elapsed = 0;
let documentDuration = 0;
let pageDuration = 0;
let documentError: Error | null = null;
let priorityError: Error | null = null;
const calls: string[] = [];
const realNow = Date.now;
const base = realNow();
const modules = {
  documents: { async readQueuedDocuments() {
    assert.ok(currentReaderExecution(), "worker must share the invocation context");
    calls.push("documents"); elapsed += documentDuration;
    if (documentError) throw documentError;
    return { read: 1, failed: 0, waiting: 0 };
  } },
  pages: {
    async readerQueuePriority() { if (priorityError) throw priorityError; return first; },
    async readQueuedPages() {
      assert.ok(currentReaderExecution()); calls.push("pages"); elapsed += pageDuration;
      return { read: 2, failed: 0, retry: 0, waiting: 0 };
    },
  },
};
(globalThis as Record<string, unknown>).__readerRouteModules = modules;
registerHooks({
  resolve(s, c, next) {
    const name = c.parentURL?.endsWith("/api/cron/reader/route.ts")
      ? ({ "@/lib/extraction/documentQueue": "documents", "@/lib/extraction/queue": "pages" } as Record<string, string>)[s] : null;
    return name ? { url: `mtl-fake:reader-route-${name}`, format: "commonjs", shortCircuit: true } : next(s, c);
  },
  load(url, c, next) {
    const prefix = "mtl-fake:reader-route-";
    return url.startsWith(prefix) ? { format: "commonjs", shortCircuit: true,
      source: `module.exports = globalThis.__readerRouteModules[${JSON.stringify(url.slice(prefix.length))}];` } : next(url, c);
  },
});
let POST: typeof import("../src/app/api/cron/reader/route").POST;
before(async () => { ({ POST } = await import("../src/app/api/cron/reader/route")); });
const oldSecret = process.env.CRON_SECRET;
beforeEach(() => {
  process.env.CRON_SECRET = "reader-route-test";
  first = "documents"; elapsed = 0; documentDuration = 0; pageDuration = 0;
  documentError = null; priorityError = null; calls.length = 0;
  Date.now = () => base + elapsed;
});
afterEach(() => {
  Date.now = realNow;
  if (oldSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = oldSecret;
});
const request = () => new Request("https://example.test/api/cron/reader", { method: "POST", headers: { authorization: "Bearer reader-route-test" } });

test("rejects unauthenticated invocations before claiming work", async () => {
  assert.equal((await POST(new Request("https://example.test/api/cron/reader", { method: "POST" }))).status, 401);
  assert.deepEqual(calls, []);
});

test("oldest due lane receives first turn and both workers share one deadline", async () => {
  first = "pages";
  const response = await POST(request());
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ["pages", "documents"]);
  assert.deepEqual(await response.json(), { ok: true, documents: { read: 1, failed: 0, waiting: 0 }, read: 2, failed: 0, retry: 0, waiting: 0, deferred: false });
  assert.equal(currentReaderExecution(), undefined);
});

test("a slow first lane does not grant the second a fresh admission window", async () => {
  documentDuration = READER_ADMISSION_MS + 1;
  const response = await POST(request());
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ["documents"]);
  const body = await response.json();
  assert.equal(body.documents.read, 1);
  assert.equal(body.deferred, true);
});

test("controlled deadline exhaustion is partial success rather than a scheduler retry", async () => {
  documentError = new ReaderDeadlineError();
  const response = await POST(request());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).deferred, true);
  assert.deepEqual(calls, ["documents"]);
});

test("a failed cleanup write remains a failure after upstream cancellation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  documentError = new Error("Could not save document reader state: database unavailable");
  const original = modules.documents.readQueuedDocuments;
  modules.documents.readQueuedDocuments = async () => {
    t.mock.timers.tick(READER_UPSTREAM_MS);
    assert.equal(currentReaderExecution()?.signal.aborted, true);
    return original();
  };
  try {
    const response = await POST(request());
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, /Could not save document reader state/);
  } finally { modules.documents.readQueuedDocuments = original; }
});

test("database failures remain observable instead of masquerading as an empty queue", async () => {
  priorityError = new Error("database unavailable");
  const response = await POST(request());
  assert.equal(response.status, 500);
  assert.deepEqual(calls, []);
});
