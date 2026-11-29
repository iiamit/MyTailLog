import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../src/lib/database.types";
import { loadRailSectionCounts } from "../src/lib/v2/rail";

// WEB-16 / 03 §13: GET /api/aircraft/{id}/rail returns the SectionTab counts without a due-engine run.

type Rows = Record<string, Record<string, unknown>[]>;

/** Just enough of the query builder: eq/in/is/gt filter rows, head+count returns a count, otherwise rows. */
function fakeClient(rows: Rows) {
  const queried: string[] = [];
  const client = {
    from(table: string) {
      queried.push(table);
      let list = [...(rows[table] ?? [])];
      let head = false;
      const q = {
        select: (_cols: string, opts?: { head?: boolean }) => ((head = Boolean(opts?.head)), q),
        eq: (k: string, v: unknown) => ((list = list.filter((r) => r[k] === v)), q),
        in: (k: string, vs: unknown[]) => ((list = list.filter((r) => vs.includes(r[k]))), q),
        is: (k: string, v: unknown) => ((list = list.filter((r) => (r[k] ?? null) === v)), q),
        gt: (k: string, v: string) => ((list = list.filter((r) => String(r[k]) > v)), q),
        order: () => q,
        // Supabase's 1000-row cap: a select without range still stops at 1000 rows.
        range: (a: number, b: number) => ((list = list.slice(a, b + 1)), q),
        then: (ok: (r: unknown) => unknown, bad?: (e: unknown) => unknown) =>
          Promise.resolve(head ? { count: list.length, error: null } : { data: list.slice(0, 1000), error: null }).then(ok, bad),
      };
      return q;
    },
  };
  return { client: client as unknown as SupabaseClient<Database>, queried };
}

const A = "ac1";
const rows: Rows = {
  page: [{ aircraft_id: A, logbook_id: "b1" }, { aircraft_id: A, logbook_id: "b1" }, { aircraft_id: A, logbook_id: "b2" }],
  log_entry: [
    { aircraft_id: A, owner_confirmed: true, page_id: "p1" },
    { aircraft_id: A, owner_confirmed: false, page_id: "p2" },
    { aircraft_id: A, owner_confirmed: false, page_id: "p2" },
    { aircraft_id: A, owner_confirmed: false, page_id: "p3" },
  ],
  maintenance_item: [{ aircraft_id: A }, { aircraft_id: A }],
  ad_compliance: [{ aircraft_id: A, status: "open" }, { aircraft_id: A, status: "not_applicable" }, { aircraft_id: A, status: "complied" }],
  document: [{ aircraft_id: A }],
  record_room: [
    { aircraft_id: A, revoked_at: null, expires_at: "2999-01-01T00:00:00Z" },
    { aircraft_id: A, revoked_at: "2026-01-01T00:00:00Z", expires_at: "2999-01-01T00:00:00Z" },
    { aircraft_id: A, revoked_at: null, expires_at: "2000-01-01T00:00:00Z" },
  ],
  aircraft_share: [{ aircraft_id: A }],
  equipment_proposal: [{ aircraft_id: A }, { aircraft_id: A }],
};

test("the owner gets every 03 §13 count", async () => {
  const { client } = fakeClient(rows);
  assert.deepEqual(await loadRailSectionCounts(client, A, { isOwner: true, canEdit: true }), {
    pages: 3,
    booksWithPages: 2,
    confirmedEntries: 1,
    trackedItems: 4,
    appliedAds: 2,
    equipment: 2,
    suggestionsWaiting: 2,
    documents: 1,
    liveLinks: 1,
    people: 1,
  });
});

test("a viewer gets no owner counts and no to-do counts, and those tables are not read", async () => {
  const { client, queried } = fakeClient(rows);
  const c = await loadRailSectionCounts(client, A, { isOwner: false, canEdit: false });
  assert.equal(c.liveLinks, null);
  assert.equal(c.people, null);
  assert.equal(c.equipment, 0);
  assert.equal(c.suggestionsWaiting, 0);
  for (const t of ["record_room", "aircraft_share", "equipment_proposal"]) assert.ok(!queried.includes(t), t);
  assert.equal(queried.filter((t) => t === "log_entry").length, 1, "only the confirmed-entries count");
});

test("the rail endpoint exists, reads as the caller and never runs the due engine", () => {
  const p = fileURLToPath(new URL("../src/app/api/aircraft/[id]/rail/route.ts", import.meta.url));
  assert.ok(existsSync(p));
  const src = readFileSync(p, "utf8");
  assert.match(src, /export async function GET/);
  assert.match(src, /createSyncClient/);
  assert.doesNotMatch(src, /loadDueInput|dueSnapshot|computeStatus/);
});

test("WEB-19: the review flag carries its count for the tablet badge, and the rail has the 72px band", async () => {
  const { railTabs } = await import("../src/lib/v2/rail");
  const base = { overdue: 0, dueSoon: 0, pages: 4, booksWithPages: 1, confirmedEntries: 2, trackedItems: 3, openSquawks: 0, toAnswer: 0, documents: 0, liveLinks: 0, people: 0 };
  const books = (toReview: number) => railTabs("a", { ...base, toReview }, true).find((t) => t.section === "books")!;
  assert.equal(books(3).flag, "3 to review");
  assert.equal(books(3).flagCount, 3);
  assert.equal(books(0).flagCount, undefined);
  const rail = readFileSync(fileURLToPath(new URL("../src/ui/Rail.tsx", import.meta.url)), "utf8");
  for (const cls of ["md:max-lg:w-[72px]", "lg:max-xl:w-[184px]", "xl:w-[216px]", "md:max-lg:h-14", "md:max-lg:text-[12px]"]) {
    assert.ok(rail.includes(cls), cls);
  }
});

test("WEB-19: at tablet width the tail moves into the board head and the spine hides its label column", () => {
  const read = (f: string) => readFileSync(fileURLToPath(new URL(`../src/ui/${f}`, import.meta.url)), "utf8");
  const board = read("Board.tsx");
  assert.match(board, /<BoardTail \/>\s*<h1/);
  assert.match(board, /spine-label[^"]*md:max-lg:hidden/);
  assert.ok(board.includes("md:max-lg:grid-cols-[1fr_auto]"));
  assert.ok(board.includes("max-lg:px-3") && board.includes("max-lg:text-[24px]"), "12px padding and 24px title below 1024");
  assert.match(read("AircraftShell.tsx"), /board-tail hidden[^"]*md:max-lg:block/);
});

test("row-based counts page past Supabase's 1000-row cap", async () => {
  const many: Rows = {
    page: Array.from({ length: 2500 }, (_, i) => ({ aircraft_id: A, logbook_id: `b${i % 3}` })),
    log_entry: Array.from({ length: 1800 }, (_, i) => ({ aircraft_id: A, owner_confirmed: false, page_id: `p${i}` })),
  };
  const { client } = fakeClient(many);
  const c = await loadRailSectionCounts(client, A, { isOwner: true, canEdit: true });
  assert.equal(c.pages, 2500);
  assert.equal(c.booksWithPages, 3);
  assert.equal(c.suggestionsWaiting, 1800);
});
