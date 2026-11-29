import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build, stale } from "../../../packages/shared/scripts/build-sync-fixtures";
import { ALWAYS_SEND, COLUMN_ALIAS, ID_KEY, MAX_MUTATIONS, MUTATIONS, MUTATION_TYPES, NESTED, isAnyRole, isOnlineOnly, type MutationType } from "../src/lib/sync/mutations";
import { PHASE4_MUTATIONS, writes } from "../src/lib/writes";
import { pushV2 } from "../src/lib/sync/v2";
import type { Db } from "../src/lib/writes";

// packages/shared/fixtures/sync-columns.json and sync-conflicts.json (09 §5.5). The Kotlin core builds its column
// table from sync-columns.json and runs sync-conflicts.json, so a stale file here means the phones disagree with
// the server about which column a payload key writes.

type Row = Record<string, unknown>;
type Case = {
  name: string;
  input: { type: MutationType; payload: Row; baseRow: Row; serverRow: Row };
  expected: { canKeepBoth: boolean; keepBoth: { payload: Row; baseFields: Row; serverAccepts: boolean } | null; naiveKeepBoth: { baseFields: Row; serverAccepts: boolean } };
};
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../packages/shared/fixtures/${name}`, import.meta.url), "utf8"));

test("sync fixtures: committed files are current", () => {
  assert.deepEqual(stale(), [], "sync fixtures are stale: cd apps/web && node --import tsx ../../packages/shared/scripts/build-sync-fixtures.ts");
  assert.equal(Object.keys(build()).length, 3);
});

test("mutations.json is the server's catalogue, and every type has a write (TST-07)", () => {
  // The Kotlin core generates MutationCatalogue.kt from this file, so the phones queue exactly what the server accepts.
  const m = fixture("mutations.json");
  assert.equal(m.maxPerPush, MAX_MUTATIONS);
  assert.deepEqual(Object.keys(m.types), MUTATION_TYPES);
  for (const t of MUTATION_TYPES) {
    assert.deepEqual(m.types[t], { base: MUTATIONS[t].base, online: isOnlineOnly(t), anyRole: isAnyRole(t) }, t);
    assert.equal(typeof writes[t], "function", t);
  }
  for (const [t, rule] of Object.entries(PHASE4_MUTATIONS)) assert.equal(m.types[t]?.base, rule.base, t);
});

test("sync-columns.json is the server's column table", () => {
  const columns = fixture("sync-columns.json");
  assert.deepEqual(columns.columnAlias, COLUMN_ALIAS);
  assert.deepEqual(columns.alwaysSend, ALWAYS_SEND);
  assert.deepEqual(columns.nested, NESTED);
  assert.equal(columns.idKey, ID_KEY.source);
});

test("sync-conflicts.json covers every aliased type, with a refused merge for each", () => {
  const cases: Case[] = fixture("sync-conflicts.json").cases;
  for (const type of Object.keys(COLUMN_ALIAS)) {
    assert.ok(cases.some((c) => c.input.type === type), `${type} has a case`);
    // entry.confirm sets one boolean: two people can't set it to two different new values, so it never clashes.
    if (type === "entry.confirm") continue;
    assert.ok(cases.some((c) => c.input.type === type && !c.expected.canKeepBoth && !c.expected.naiveKeepBoth.serverAccepts), `${type} has a refused merge`);
  }
  for (const c of cases) {
    // Whatever the phone offers as Keep both, the server accepts.
    if (c.expected.keepBoth) assert.equal(c.expected.keepBoth.serverAccepts, true, c.name);
  }
});

/** The push path only: a ledger holding the recorded conflict, edit access, and nothing else to write to. */
function ledgerOnly(conflict: Row) {
  const writes: { table: string; patch: unknown }[] = [];
  const q = (table: string) => {
    const chain = {
      select: () => chain, eq: () => chain, in: () => chain,
      then: (res: (v: unknown) => unknown) => Promise.resolve({ data: table === "sync_mutation" ? [conflict] : [], error: null }).then(res),
    };
    return chain;
  };
  const rpc = async (name: string, args: Row) => {
    if (name === "record_sync_result") { writes.push({ table: "sync_mutation", patch: args.p_result }); return { data: args.p_result, error: null }; }
    if (name === "can_edit_aircraft") return { data: true, error: null };
    writes.push({ table: name, patch: args });
    return { data: { status: "ok", row: null }, error: null };
  };
  return { db: { from: q, rpc } as unknown as Db, writes };
}

test("push v2: re-sending a whole conflicted change as keep_both is refused wherever the fixture says so", async () => {
  const cases: Case[] = fixture("sync-conflicts.json").cases;
  const refused = cases.filter((c) => !c.expected.naiveKeepBoth.serverAccepts);
  assert.ok(refused.length >= 5);
  for (const c of refused) {
    const id = "m-" + c.name.length;
    const conflict = { id, status: "conflict", resolved_at: null, response: { id, status: "conflict", row: c.input.serverRow } };
    const { db, writes } = ledgerOnly(conflict);
    const r = await pushV2(db, "u", { mutations: [{
      id, type: c.input.type, aircraftId: "ac-n734dm", payload: c.input.payload, base: c.input.serverRow.updated_at,
      resolution: "keep_both", baseFields: c.expected.naiveKeepBoth.baseFields,
    }] });
    const [res] = (r.body as { results: { status: string; row?: Row }[] }).results;
    assert.equal(res.status, "conflict", c.name);
    assert.deepEqual(res.row, c.input.serverRow, c.name);
    assert.deepEqual(writes.map((w) => w.table), ["sync_mutation"], `${c.name}: nothing but the conflict record is written`);
  }
});
