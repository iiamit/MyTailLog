import { test } from "node:test";
import assert from "node:assert/strict";
import { reportEntries } from "../src/lib/reportEntries";
test("the records report includes more than one hosted row limit and refuses partial errors", async () => {
  const rows = Array.from({ length: 1203 }, (_, id) => ({ id: String(id) }));
  const ranges: number[][] = [];
  const chain = { select: () => chain, eq: (_col: string, id: string) => { assert.equal(id, "aircraft"); return chain; }, order: () => chain,
    range: async (from: number, to: number) => { ranges.push([from, to]); return { data: rows.slice(from, to + 1), error: null }; } };
  const db = { from: (table: string) => { assert.equal(table, "log_entry"); return chain; } };
  assert.equal((await reportEntries(db as never, "aircraft")).length, 1203);
  assert.deepEqual(ranges, [[0, 499], [500, 999], [1000, 1499]]);
  chain.range = async () => ({ data: null, error: new Error("offline") }) as never;
  await assert.rejects(reportEntries(db as never, "aircraft"), /complete records report could not be loaded/);
});
