import { registerHooks } from "node:module";
import { before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

type Args = Record<string, unknown>;
const calls: { name: string; args: Args }[] = [];
let readinessError: { message: string } | null = null;
const svc = {
  from: () => assert.fail("An empty recovery result must not fan out to batch, inbox or device reads"),
  async rpc(name: string, args: Args) {
    calls.push({ name, args });
    if (name === "ready_reading_batch_notices") return { data: [], error: readinessError };
    if (name === "claim_reading_pages") return { data: [], error: null };
    assert.fail(`Unexpected per-batch RPC: ${name}`);
  },
};
const modules = {
  service: { createServiceClient: () => svc },
  pipeline: { extractPage: () => assert.fail("No pages were claimed") },
};
(globalThis as Record<string, unknown>).__readingWorkerModules = modules;
registerHooks({
  resolve(s, c, next) {
    const name = c.parentURL?.endsWith("/queue.ts")
      ? ({ "@/lib/supabase/service": "service", "./pipeline": "pipeline" } as Record<string, string>)[s] : null;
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
beforeEach(() => { calls.length = 0; readinessError = null; });

test("unready batches cause one recovery RPC and no per-batch network fanout", async () => {
  // PostgreSQL excludes incomplete/parked rows (covered against a real database
  // by scripts/test-reading-notice-recovery.py). The worker must honor that empty result.
  assert.deepEqual(await readQueuedPages(), { read: 0, failed: 0, retry: 0, waiting: 0 });
  assert.deepEqual(calls, [
    { name: "ready_reading_batch_notices", args: { p_after: null } },
    { name: "claim_reading_pages", args: { p_limit: 4 } },
  ]);
});

test("a failed readiness query surfaces instead of falling back to scanning every batch", async () => {
  readinessError = { message: "database unavailable" };
  await assert.rejects(readQueuedPages(), (error) => error === readinessError);
  assert.deepEqual(calls, [{ name: "ready_reading_batch_notices", args: { p_after: null } }]);
});
