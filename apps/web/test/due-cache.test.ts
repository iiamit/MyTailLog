import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";
import { build } from "../../../packages/shared/scripts/build-map-fixtures";
import { createDueCache, type DueCacheDeps } from "../src/lib/due/load";
import { computeStatus } from "../src/lib/due/engine";
import { buildMapModel, type MapInput } from "../src/lib/mapModel";

// WEB-16: the due load is cached across requests by change_log.seq, and a v2 request runs at most one loadDueInput.

const fixture = Object.values(build())
  .map((t) => JSON.parse(t) as { cases: { name: string; today: string; input: MapInput }[] })
  .flatMap((f) => f.cases)
  .find((c) => c.name.startsWith("N734DM"))!;

function world() {
  const { aircraft, record_room, ...tables } = structuredClone(fixture.input);
  const state = { seq: 10, today: fixture.today, record_room: record_room ?? [], visible: true, now: 0, seqKnown: true };
  const calls = { head: 0, tables: 0 };
  const deps: Partial<DueCacheDeps> = {
    head: async () => {
      calls.head++;
      if (!state.visible) return null;
      return { aircraft, record_room: state.record_room, today: state.today, inputsSeq: state.seq, seqKnown: state.seqKnown, preferences: null };
    },
    tables: async () => {
      calls.tables++;
      return structuredClone(tables);
    },
    now: () => state.now,
  };
  return { state, calls, deps };
}

const db = {} as SupabaseClient;

test("a second load at the same change_log seq reuses the tables, the snapshot and the map model", async () => {
  const w = world();
  const cache = createDueCache(w.deps);
  const first = await cache.load(db, "ac1", "u1");
  const second = await cache.load(db, "ac1", "u1");
  assert.ok(first && second);
  assert.equal(w.calls.tables, 1, "the 15-table load ran once");
  assert.equal(w.calls.head, 2, "the aircraft gate and seq are read on every request");
  assert.equal(second.snap, first.snap, "the engine ran once");
  assert.equal(second.model(), first.model(), "the map model was built once");
  assert.deepEqual(first.snap, computeStatus(first.loaded.input, fixture.today));
});

test("a write (seq moves) reloads; the stale entry is dropped", async () => {
  const w = world();
  const cache = createDueCache(w.deps);
  await cache.load(db, "ac1", "u1");
  w.state.seq = 11;
  await cache.load(db, "ac1", "u1");
  assert.equal(w.calls.tables, 2);
  assert.equal(cache.size(), 1);
});

test("the cache is per caller, per day and per record-room state", async () => {
  const w = world();
  const cache = createDueCache(w.deps);
  await cache.load(db, "ac1", "u1");
  await cache.load(db, "ac1", "u2");
  assert.equal(w.calls.tables, 2, "another user never sees this user's RLS-filtered rows");
  w.state.today = "2099-01-01";
  await cache.load(db, "ac1", "u1");
  assert.equal(w.calls.tables, 3, "a new day recomputes");
  w.state.record_room = [{ id: "r1", purpose: "buyer", revoked_at: null, expires_at: "2099-12-31T00:00:00Z" } as never];
  await cache.load(db, "ac1", "u1");
  assert.equal(w.calls.tables, 4, "record_room has no change_log trigger, so it is part of the key");
});

test("a failed change_log seq read bypasses the cache: nothing is reused or stored", async () => {
  const w = world();
  const cache = createDueCache(w.deps);
  await cache.load(db, "ac1", "u1");
  w.state.seqKnown = false;
  const a = await cache.load(db, "ac1", "u1");
  const b = await cache.load(db, "ac1", "u1");
  assert.ok(a && b);
  assert.equal(w.calls.tables, 3, "each load without a seq reads the tables fresh");
  assert.notEqual(a.snap, b.snap);
  assert.equal(cache.size(), 1, "the bypassed loads were not stored");
  assert.deepEqual(a.snap, computeStatus(a.loaded.input, fixture.today));
});

test("a caller who lost access gets null even with a warm cache", async () => {
  const w = world();
  const cache = createDueCache(w.deps);
  assert.ok(await cache.load(db, "ac1", "u1"));
  w.state.visible = false;
  assert.equal(await cache.load(db, "ac1", "u1"), null);
});

test("entries expire and the cache is bounded", async () => {
  const w = world();
  const cache = createDueCache({ ...w.deps, ttlMs: 1000, max: 2 });
  await cache.load(db, "ac1", "u1");
  w.state.now = 1001;
  await cache.load(db, "ac1", "u1");
  assert.equal(w.calls.tables, 2, "expired after the TTL");
  await cache.load(db, "ac2", "u1");
  await cache.load(db, "ac3", "u1");
  assert.equal(cache.size(), 2);
});

function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}

test("the engine and the map model never mutate their (shared, cached) input", () => {
  for (const c of Object.values(build()).flatMap((t) => (JSON.parse(t) as { cases: { today: string; input: MapInput }[] }).cases)) {
    if (!c.input.aircraft) continue;
    const input = deepFreeze(structuredClone(c.input));
    // Strict-mode modules throw on a write to a frozen object.
    computeStatus(input, c.today);
    buildMapModel(input, c.today);
  }
});

test("v2 screens load the due input only through the request-cached dueSnapshot", () => {
  const root = fileURLToPath(new URL("../src/app/(v2)/", import.meta.url));
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : /\.tsx?$/.test(n) ? [join(d, n)] : []));
  // Server actions run in their own request; everything that renders goes through dueSnapshot.
  const offenders = walk(root)
    .filter((f) => !/actions\.ts$/.test(f))
    .filter((f) => /\bloadDueInput\b/.test(readFileSync(f, "utf8")))
    .map((f) => relative(root, f));
  assert.deepEqual(offenders, []);
});

test("indirect due loads in v2 screens reuse the snapshot's input", () => {
  // Only the share builders wrap loadDueInput outside lib/due; a v2 screen must hand them dueSnapshot's load.
  // Server actions (lib/actions) and writes (lib/writes) run in their own request, never while a screen renders.
  const lib = fileURLToPath(new URL("../src/lib/", import.meta.url));
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : /\.tsx?$/.test(n) ? [join(d, n)] : []));
  const wrappers = walk(lib)
    .filter((f) => /\bloadDueInput\b/.test(readFileSync(f, "utf8")))
    .map((f) => relative(lib, f).replace(/\\/g, "/"))
    .filter((f) => !/^(actions|writes)\//.test(f))
    .sort();
  assert.deepEqual(wrappers, ["due/load.ts", "share/model.ts"]);

  const v2 = fileURLToPath(new URL("../src/app/(v2)/", import.meta.url));
  const calls = walk(v2)
    .filter((f) => !/actions\.ts$/.test(f))
    .flatMap((f) => [...readFileSync(f, "utf8").matchAll(/loadShareInput\(([^;]*?)\)(?:\.catch|;)/g)].map((m) => ({ f: relative(v2, f), args: m[1] })));
  assert.ok(calls.length > 0, "the share preview calls loadShareInput");
  for (const c of calls) assert.equal(c.args.split(",").length, 4, `${c.f} should pass dueSnapshot's load to loadShareInput`);
});

test("every section under the binder has its own loading.tsx (03 §16)", () => {
  const binder = fileURLToPath(new URL("../src/app/(v2)/v2/aircraft/[id]/", import.meta.url));
  const sections = readdirSync(binder).filter((n) => !n.startsWith("[") && statSync(join(binder, n)).isDirectory());
  // 14 since Engine history moved under Hours and engine (hours/engine).
  assert.ok(sections.length >= 14);
  const missing = sections.filter((s) => !statSync(join(binder, s), { throwIfNoEntry: false }) || !readdirSync(join(binder, s)).includes("loading.tsx"));
  assert.deepEqual(missing, []);
});
