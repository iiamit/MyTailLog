import { test } from "node:test";
import assert from "node:assert/strict";
import { confirmReviewEntries, undoReviewConfirmation } from "../src/lib/writes/review";
import { runGapPass } from "../src/lib/gapPass";
import type { Db } from "../src/lib/writes";

// Gaps go stale when a confirm path skips detection (09 §3.8 rule 4): the review
// desk's batch confirm and undo now refresh them, inserts can't duplicate a gap,
// and the nightly pass (09 §6) walks every aircraft.

type Row = Record<string, unknown>;

/** Stand-in for one aircraft whose airframe book has confirmed entries in 1998 and 2005 (a 7-year gap). */
function fake(o: { rpcStatus?: string; rpcError?: boolean; entries?: Row[]; upsertError?: { message: string; code?: string } } = {}) {
  const calls: string[] = [];
  const writes: { table: string; op: string; rows: unknown; options?: unknown }[] = [];
  const entries = o.entries ?? [
    { id: "e1", logbook_id: "lb", page_id: "p", entry_date: "1998-01-01", trust: "confirmed", replaced_by_entry_id: null, is_continuation: false, entry_kind: null, description: "Oil change" },
    { id: "e2", logbook_id: "lb", page_id: "p", entry_date: "2005-01-01", trust: "confirmed", replaced_by_entry_id: null, is_continuation: false, entry_kind: null, description: "Oil change" },
  ];
  const from = (table: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "gt", "limit"]) q[m] = () => q;
    q.range = () => Promise.resolve({ data: table === "log_entry" ? entries : [], error: null });
    q.maybeSingle = () => Promise.resolve({ data: table === "aircraft" ? { year: null } : null, error: null });
    q.insert = (rows: unknown) => (writes.push({ table, op: "insert", rows }), Promise.resolve({ error: null }));
    q.upsert = (rows: unknown, options: unknown) => (writes.push({ table, op: "upsert", rows, options }), Promise.resolve({ error: o.upsertError ?? null }));
    q.update = () => q;
    q.then = (res: (v: unknown) => unknown) =>
      Promise.resolve({ data: table === "logbook" ? [{ id: "lb", type: "airframe", component_ref: null, title: null }] : [], error: null }).then(res);
    return q;
  };
  const rpc = async (name: string) => {
    calls.push(name);
    return { data: { status: o.rpcStatus ?? "ok", row: {} }, error: o.rpcError ? { message: "conflict" } : null };
  };
  return { db: { from, rpc } as unknown as Db, calls, writes };
}

const confirmArgs = { p_page: "p", p_book: null, p_page_base: null, p_writes: [], p_whole: true };

test("a review-desk confirm refreshes the aircraft's gaps", async () => {
  const { db, calls, writes } = fake();
  const r = await confirmReviewEntries(db, "ac", confirmArgs);
  assert.equal(r.error, null);
  assert.deepEqual(calls, ["confirm_review_entries"]);
  const gap = writes.find((w) => w.table === "logbook_gap");
  assert.ok(gap, "gap detection ran after the confirm");
  assert.deepEqual(gap.rows, [{ logbook_id: "lb", from_date: "1998-01-01", to_date: "2005-01-01", source: "coverage_rule", aircraft_id: "ac" }]);
});

test("gap inserts skip a gap another run already stored (unique key, 0126)", async () => {
  const { db, writes } = fake();
  await confirmReviewEntries(db, "ac", confirmArgs);
  const gap = writes.find((w) => w.table === "logbook_gap")!;
  assert.equal(gap.op, "upsert");
  assert.deepEqual(gap.options, { onConflict: "logbook_id,from_date,to_date,source", ignoreDuplicates: true });
});

test("a failed gap insert is logged, not swallowed, and never fails the confirm", async (t) => {
  // e.g. the web build deployed before 0126: PostgREST refuses an onConflict with no matching unique key.
  const logged: string[] = [];
  t.mock.method(console, "error", (msg: unknown) => { logged.push(String(msg)); });
  const { db } = fake({ upsertError: { message: "there is no unique or exclusion constraint matching the ON CONFLICT specification", code: "42P10" } });
  const r = await confirmReviewEntries(db, "ac", confirmArgs);
  assert.equal(r.error, null);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /^\[gaps\] refresh insert failed for aircraft ac \(42P10\): there is no unique/);
});

test("an undo refreshes gaps too; a refused confirm does not", async () => {
  const undo = fake();
  await undoReviewConfirmation(undo.db, "ac", { p_entries: {}, p_pages: {} });
  assert.ok(undo.writes.some((w) => w.table === "logbook_gap"));

  const refused = fake({ rpcStatus: "conflict" });
  await confirmReviewEntries(refused.db, "ac", confirmArgs);
  assert.deepEqual(refused.writes, []);
  const failed = fake({ rpcError: true });
  await undoReviewConfirmation(failed.db, "ac", { p_entries: {}, p_pages: {} });
  assert.deepEqual(failed.writes, []);
});

test("the nightly pass walks every aircraft in id order and hands back a cursor when out of time", async () => {
  const ids = Array.from({ length: 150 }, (_, i) => `00000000-0000-4000-a000-${String(i).padStart(12, "0")}`);
  const db = {
    from: () => {
      let after = "";
      const q = {
        select: () => q,
        gt: (_c: string, v: string) => ((after = v), q),
        order: () => q,
        limit: (n: number) => Promise.resolve({ data: ids.filter((id) => id > after).slice(0, n).map((id) => ({ id })), error: null }),
      };
      return q;
    },
  } as unknown as Db;
  const seen: string[] = [];
  const all = await runGapPass(db, { budgetMs: 1e9, refresh: async (_db, id) => void seen.push(id) });
  assert.deepEqual(all, { processed: 150, next: null });
  assert.deepEqual(seen, ids);

  let clock = 0;
  const partial = await runGapPass(db, { budgetMs: 10, now: () => clock, refresh: async () => void (clock += 1) });
  assert.deepEqual(partial, { processed: 10, next: ids[9] });
  const rest: string[] = [];
  const resumed = await runGapPass(db, { after: partial.next, budgetMs: 1e9, refresh: async (_db, id) => void rest.push(id) });
  assert.deepEqual(resumed, { processed: 140, next: null });
  assert.equal(rest[0], ids[10]);
});
