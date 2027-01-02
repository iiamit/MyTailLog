import { registerHooks } from "node:module";
import { before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { ReaderDeadlineError } from "../src/lib/extraction/readerExecution";

type Args = Record<string, unknown>;
const calls: { name: string; args: Args }[] = [];
let readinessError: { message: string } | null = null;
let page: Args | null = null;
let extraction: () => Promise<void>;
let paidCalls = 0;
let released = 0;
let writeError: string | null = null;
const svc = {
  from(table: string) {
    assert.ok(page, "An empty recovery result must not fan out to batch, inbox or device reads");
    let patch: Args | undefined;
    const filters: [string, unknown][] = [];
    let states: unknown[] | undefined;
    const run = async () => {
      if (patch && !writeError && page && filters.every(([key, value]) => page![key] === value) && (!states || states.includes(page.extraction_status))) Object.assign(page, patch);
      return { data: table === "log_entry" ? [] : table === "page" ? page : null, error: patch && writeError ? { message: writeError } : null };
    };
    const q = {
      select: () => q, in: (key: string, values: unknown[]) => { if (key === "extraction_status") states = values; return q; },
      eq: (key: string, value: unknown) => { filters.push([key, value]); return q; },
      update: (value: Args) => { patch = value; return q; },
      maybeSingle: run, then: (resolve: (value: unknown) => unknown) => run().then(resolve),
    };
    return q;
  },
  async rpc(name: string, args: Args) {
    calls.push({ name, args });
    if (name === "ready_reading_batch_notices") return { data: [], error: readinessError };
    if (name === "claim_reading_pages") {
      if (!page || page.extraction_status !== "queued") return { data: [], error: null };
      page.extraction_status = "processing";
      page.read_attempts = Number(page.read_attempts) + 1;
      return { data: [{ ...page }], error: null };
    }
    assert.fail(`Unexpected per-batch RPC: ${name}`);
  },
};
const modules = {
  service: { createServiceClient: () => svc },
  pipeline: { extractPage: () => { paidCalls++; return extraction(); } },
  images: { configureImageWorker() {} },
  lease: { withJobLease: (_svc: unknown, _key: string, work: () => Promise<unknown>) => work() },
  progress: { sendReadingProgress: async () => {} },
  ai: {
    prepareAi: async () => ({ ownKey: false, provider: "anthropic", apiKey: "test-placeholder" }),
    reserveAiCall: async () => "reservation", releaseAiReservation: async () => { released++; },
    runWithAiContext: (_context: unknown, work: () => Promise<unknown>) => work(), logAiUsage() {},
  },
};
(globalThis as Record<string, unknown>).__readingWorkerModules = modules;
registerHooks({
  resolve(s, c, next) {
    const name = c.parentURL?.endsWith("/queue.ts")
      ? ({ "@/lib/supabase/service": "service", "./pipeline": "pipeline", "@/lib/images/guard": "images", "@/lib/jobLease": "lease", "./readingProgress": "progress", "./aiContext": "ai" } as Record<string, string>)[s] : null;
    return name ? { url: `mtl-fake:reading-worker-${name}`, format: "commonjs", shortCircuit: true } : next(s, c);
  },
  load(url, c, next) {
    const prefix = "mtl-fake:reading-worker-";
    return url.startsWith(prefix) ? {
      format: "commonjs", shortCircuit: true,
      source: `module.exports = globalThis.__readingWorkerModules[${JSON.stringify(url.slice(prefix.length))}];`,
    } : next(url, c);
  },
});
let readQueuedPages: typeof import("../src/lib/extraction/queue").readQueuedPages;
before(async () => { ({ readQueuedPages } = await import("../src/lib/extraction/queue")); });
beforeEach(() => {
  calls.length = 0; readinessError = null; page = null; paidCalls = 0; released = 0; writeError = null;
  extraction = async () => assert.fail("No pages were claimed");
});
const queuedPage = (attempts = 0) => ({ id: "page", aircraft_id: "aircraft", batch_id: null,
  queued_by: "payer", extraction_status: "queued", read_attempts: attempts, read_lease_token: "generation" });

test("unready batches cause one recovery RPC and no per-batch network fanout", async () => {
  // PostgreSQL excludes incomplete/parked rows (covered against a real database
  // by scripts/test-reading-notice-recovery.py). The worker must honor that empty result.
  assert.deepEqual(await readQueuedPages(), { read: 0, failed: 0, retry: 0, waiting: 0 });
  assert.deepEqual(calls, [
    { name: "ready_reading_batch_notices", args: { p_after: null } },
    { name: "claim_reading_pages", args: { p_limit: 4, p_fenced: true } },
  ]);
});

test("a failed readiness query surfaces instead of falling back to scanning every batch", async () => {
  readinessError = { message: "database unavailable" };
  await assert.rejects(readQueuedPages(), (error) => error === readinessError);
  assert.deepEqual(calls, [{ name: "ready_reading_batch_notices", args: { p_after: null } }]);
});


test("one failed page cannot immediately claim and spend again", async () => {
  page = queuedPage();
  extraction = async () => { page!.extraction_status = "failed"; throw new Error("provider unavailable"); };
  assert.deepEqual(await readQueuedPages(), { read: 0, failed: 0, retry: 1, waiting: 0 });
  assert.equal(paidCalls, 1);
  assert.equal(released, 1);
  assert.equal(page.extraction_status, "waiting_allowance");
  assert.ok(Date.parse(String(page.read_after)) >= Date.now() + 295_000);
  await readQueuedPages();
  assert.equal(paidCalls, 1, "the next minute must also leave a future retry alone");
});

test("an ambiguous cancelled paid call preserves its attempt and waits before retry", async () => {
  page = queuedPage();
  extraction = async () => { throw new ReaderDeadlineError(); };
  assert.deepEqual(await readQueuedPages(), { read: 0, failed: 0, retry: 0, waiting: 1 });
  assert.equal(page.read_attempts, 1);
  assert.equal(page.extraction_status, "waiting_allowance");
  assert.ok(Date.parse(String(page.read_after)) >= Date.now() + 295_000);
  assert.equal(paidCalls, 1);
  assert.equal(released, 1);
});

test("a second ambiguous timeout becomes terminal instead of creating a recovery loop", async () => {
  page = queuedPage(1);
  extraction = async () => { throw new ReaderDeadlineError(); };
  await readQueuedPages();
  assert.equal(page.extraction_status, "failed");
  assert.equal(page.read_attempts, 2);
  await readQueuedPages();
  assert.equal(paidCalls, 1);
});

test("an old cancelled worker cannot defer a page reset by a newer reread", async () => {
  page = queuedPage();
  extraction = async () => {
    page!.extraction_status = "pending"; page!.read_lease_token = null;
    throw new ReaderDeadlineError();
  };
  await readQueuedPages();
  assert.equal(page.extraction_status, "pending");
  assert.equal(page.read_lease_token, null);
  assert.equal(page.read_after, undefined);
});

test("a completed extraction stays completed if an optional step hits the deadline", async () => {
  page = queuedPage();
  extraction = async () => { page!.extraction_status = "extracted"; throw new ReaderDeadlineError(); };
  await readQueuedPages();
  assert.equal(page.extraction_status, "extracted");
  assert.equal(page.read_after, undefined);
});


test("a failed cancellation write is surfaced after all claimed pages settle", async () => {
  page = queuedPage();
  extraction = async () => { throw new ReaderDeadlineError(); };
  writeError = "database unavailable";
  await assert.rejects(readQueuedPages(), /Could not save reader state: database unavailable/);
  assert.equal(page.extraction_status, "processing");
  assert.equal(paidCalls, 1);
  assert.equal(released, 1);
});
