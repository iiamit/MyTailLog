import { registerHooks } from "node:module";
import { before, test } from "node:test";
import assert from "node:assert/strict";

let extractionError: Error | null = null;
let released = 0;
const query = {
  select: () => query, eq: () => query,
  single: async () => ({ data: { id: "page", aircraft_id: "aircraft", logbook_id: "book", storage_path: "page.png" } }),
};
const modules = {
  sync: { createSyncClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "owner" } } }) },
    from: () => query, rpc: async () => ({ data: true }),
  }) },
  pipeline: { extractPage: async () => {
    if (extractionError) throw extractionError;
    return { entryCount: 1, unconfirmedCount: 1, detectedPageCount: 1, minConfidence: 0.9, equipmentProposed: 0 };
  } },
  ai: {
    prepareAi: async () => ({ provider: "anthropic", apiKey: "synthetic", ownKey: false }),
    reserveAiCall: async () => "reservation", releaseAiReservation: async () => { released++; },
    runWithAiContext: (_ctx: unknown, work: () => Promise<unknown>) => work(), logAiUsage() {}, aiBudgetMessage: () => "Allowance used",
  },
};
(globalThis as Record<string, unknown>).__syncExtractModules = modules;
registerHooks({
  resolve(s, c, next) {
    const name = decodeURIComponent(c.parentURL ?? "").endsWith("/api/pages/[pageId]/extract/route.ts")
      ? ({ "@/lib/supabase/sync": "sync", "@/lib/extraction/pipeline": "pipeline", "@/lib/extraction/aiContext": "ai" } as Record<string, string>)[s] : null;
    return name ? { url: `mtl-fake:sync-extract-${name}`, format: "commonjs", shortCircuit: true } : next(s, c);
  },
  load(url, c, next) {
    const prefix = "mtl-fake:sync-extract-";
    return url.startsWith(prefix) ? { format: "commonjs", shortCircuit: true,
      source: `module.exports = globalThis.__syncExtractModules[${JSON.stringify(url.slice(prefix.length))}];` } : next(url, c);
  },
});
let POST: typeof import("../src/app/api/pages/[pageId]/extract/route").POST;
before(async () => { ({ POST } = await import("../src/app/api/pages/[pageId]/extract/route")); });
const read = () => POST(new Request("https://example.test/api/pages/page/extract", {
  method: "POST", body: "{}", headers: { "content-type": "application/json" },
}), { params: Promise.resolve({ pageId: "page" }) });

test("active synchronous reading conflicts are actionable, release reservations, and leave other failures observable", async () => {
  extractionError = new Error("Page reading changed; discard the old result");
  const conflict = await read();
  assert.equal(conflict.status, 409);
  assert.match((await conflict.json()).error, /already being read.*finish/);
  assert.equal(released, 1);
  extractionError = new Error("database unavailable");
  assert.equal((await read()).status, 500);
  assert.equal(released, 2);
  extractionError = null;
  const success = await read();
  assert.equal(success.status, 200);
  assert.equal((await success.json()).entryCount, 1);
  assert.equal(released, 3);
});
