// Mark done on the phones (NAT-03, 06 M-STATUS-06/07). packages/shared/fixtures/mark-done.json pins the payload the
// phones queue and the new-due preview they show; the Kotlin core runs the same file (MarkDoneFixturesTest). Here the
// payload goes through the server's own write (lib/writes/maintenance.ts markDone) with a fake client, the rows the
// SQL function would add are laid over the input, and computeStatus must show exactly the previewed item.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Db } from "../src/lib/writes";
import * as maintenance from "../src/lib/writes/maintenance";
import { ALGO_VERSION, computeStatus, type DueInput, type DueItem, type MeterName } from "../src/lib/due/engine";
import { applyMarkDone, markDonePayload, markDoneProblem, previewMarkDone, type MarkDoneRequest } from "../src/lib/due/markDone";
import { build, stale } from "../../../packages/shared/scripts/build-markdone-fixtures";

type Case = {
  name: string; today: string; input: DueInput; request: MarkDoneRequest;
  expected: { problem: string | null; label: string | null; payload: Record<string, unknown> | null; item: DueItem | null };
};
const file = JSON.parse(readFileSync(new URL("../../../packages/shared/fixtures/mark-done.json", import.meta.url), "utf8")) as {
  algoVersion: number; mutationId: string; cases: Case[];
};

test("mark-done fixture: committed file is current, for this engine version, with accepted and refused cases", () => {
  assert.equal(stale(), false, "stale: cd apps/web && node --import tsx ../../packages/shared/scripts/build-markdone-fixtures.ts");
  assert.equal(JSON.parse(build()).algoVersion, ALGO_VERSION);
  assert.equal(file.algoVersion, ALGO_VERSION);
  assert.ok(file.cases.filter((c) => c.expected.payload).length >= 10);
  assert.ok(file.cases.filter((c) => c.expected.problem).length >= 4);
  assert.ok(file.cases.some((c) => c.request.vor && c.expected.payload), "a VOR check with its 91.171(d) log");
});

/** What SQL mark_maintenance_done adds for these RPC arguments (supabase/migrations/0109, 0134, 0165). */
function serverRows(input: DueInput, args: Record<string, unknown>): DueInput {
  const patch = args.p_patch as Record<string, unknown>;
  const reading = args.p_reading as { id: string; reading_date: string; tach: number | null; hobbs: number | null; airframe: number | null } | null;
  const entry = args.p_entry as { id: string; logbook_id: string; entry_date: string; tach: number | null; hobbs: number | null; description: string; work_performed: string | null; signature_name: string | null } | null;
  const completion = args.p_completion as { id: string; done_date: string; done_hours: number | null; log_entry_id?: string | null } | null;
  return {
    ...input,
    maintenance_item: (input.maintenance_item ?? []).map((m) => (m.id === args.p_item ? { ...m, ...patch } : m)),
    hours_reading: [...(input.hours_reading ?? []), ...(reading ? [{ ...reading, source: "manual" }] : [])],
    // owner_confirmed = true and no mechanic certificate: the generated trust column reads "confirmed".
    log_entry: [...(input.log_entry ?? []), ...(entry ? [{ ...entry, page_id: null, trust: "confirmed" as const }] : [])],
    item_completion: [...(input.item_completion ?? []), ...(completion ? [{
      id: completion.id, maintenance_item_id: String(args.p_item), ad_compliance_id: null, log_entry_id: entry ? entry.id : completion.log_entry_id ?? null,
      done_date: completion.done_date, done_hours: completion.done_hours,
    }] : [])],
  };
}

for (const c of file.cases.filter((x) => x.expected.payload)) {
  test(`mark done: the server's write of the payload gives the previewed item — ${c.name}`, async () => {
    const item = c.input.maintenance_item!.find((m) => m.id === c.request.itemId)!;
    const loaded = { ...item, aircraft_id: c.input.aircraft.id, updated_at: "2026-11-01T10:00:00Z" };
    const calls: Record<string, unknown>[] = [];
    const db = {
      from: () => { const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: loaded, error: null }) }; return q; },
      rpc: async (name: string, args: Record<string, unknown>) => {
        if (name === "can_edit_aircraft") return { data: true, error: null };
        assert.equal(name, "mark_maintenance_done");
        calls.push(args);
        return { data: { status: "ok", row: loaded }, error: null };
      },
    } as unknown as Db;
    const payload = c.expected.payload as unknown as maintenance.MarkDoneInput;
    assert.equal((await maintenance.markDone(db, { aircraftId: c.input.aircraft.id, userId: "owner" }, payload, loaded.updated_at)).status, "ok");
    assert.equal(calls.length, 1);
    const args = calls[0];
    // One id keys the reading, the completion and the 91.171(d) entry, so a retried push writes none of them twice.
    if (args.p_reading) assert.equal((args.p_reading as { id: string }).id, file.mutationId);
    assert.equal((args.p_completion as { id: string }).id, file.mutationId);
    assert.equal(args.p_entry != null, Boolean(c.request.vor), "a VOR check writes the log entry, a plain Mark done doesn't");
    if (c.request.vor) {
      const e = args.p_entry as Record<string, unknown>;
      assert.equal(e.signature_name, c.request.vor.signature.trim());
      assert.match(String(e.work_performed), /14 CFR 91\.171/);
      assert.equal((args.p_completion as { source: string }).source, "vor_check");
    }
    // "Link the logbook entry": the completion points at that entry, unless this call writes the VOR entry itself.
    assert.equal((args.p_completion as { log_entry_id?: string }).log_entry_id ?? null, c.request.vor ? null : c.request.linkEntryId ?? null);
    const after = computeStatus(serverRows(c.input, args), c.today).items.find((i) => i.key === `mx:${c.request.itemId}`) ?? null;
    assert.deepEqual(c.expected.item, JSON.parse(JSON.stringify(after)));
    assert.deepEqual(previewMarkDone(c.input, file.mutationId, c.request, c.today), after);
  });
}

test("mark done: the preview differs from today's status where the change moves the item", () => {
  const c = file.cases.find((x) => x.name.startsWith("due-soon transponder"))!;
  const before = computeStatus(c.input, c.today).items.find((i) => i.key === "mx:mx-xpdr")!;
  assert.equal(before.status, "due_soon");
  assert.equal(c.expected.item?.status, "current");
});

test("mark done: refusals", () => {
  const base: MarkDoneRequest = { itemId: "mx-1", itemLabel: "Annual", date: "2026-11-18", hours: null, meter: "tach" };
  assert.equal(markDoneProblem(base, "2026-11-18"), null);
  assert.equal(markDoneProblem({ ...base, date: "2026-11-19" }, "2026-11-18"), "Pick a date on or before today.");
  assert.equal(markDoneProblem({ ...base, hours: Number.NaN }, "2026-11-18"), "Hours must be zero or a positive number.");
  assert.equal(markDoneProblem({ ...base, meter: "odometer" as MeterName }, "2026-11-18"), "Pick a valid meter.");
  assert.equal(markDoneProblem({ ...base, linkEntryId: "page-12" }, "2026-11-18"), "That entry isn't on this aircraft.");
  assert.equal(markDoneProblem({ ...base, linkEntryId: "5e7a1c2b-3d4f-4a6b-8c9d-0e1f2a3b4c5d" }, "2026-11-18"), null);
  const vor = { place: "KBED VOT", bearingError: "+1°", logbookId: "lb", signature: "Pat Owner" };
  assert.equal(markDoneProblem({ ...base, vor }, "2026-11-18"), null);
  for (const k of ["place", "bearingError", "logbookId", "signature"] as const)
    assert.match(markDoneProblem({ ...base, vor: { ...vor, [k]: " " } }, "2026-11-18") ?? "", /91\.171\(d\)/, k);
});

test("mark done: the payload keeps the meter's value on its own key and nulls the VOR fields without a VOR log", () => {
  const p = markDonePayload("m1", { itemId: "mx-1", itemLabel: "Oil", date: "2026-11-18", hours: 10.5, meter: "hobbs" });
  assert.deepEqual(p, {
    itemId: "mx-1", entryId: "m1", completionId: "m1", recordCompletion: true, date: "2026-11-18", hours: 10.5, meter: "hobbs",
    logbookId: null, description: null, workPerformed: null, signature: null, linkEntryId: null, tach: null, hobbs: 10.5,
  });
  const input: DueInput = { aircraft: { id: "a", tail_number: "N1" }, maintenance_item: [] };
  assert.equal(applyMarkDone(input, "m1", { itemId: "x", itemLabel: "X", date: "2026-11-18", hours: null, meter: "tach" }).hours_reading?.length, 0);
});

test("mark done: a linked entry is checked for shape before anything is written", async () => {
  const calls: string[] = [];
  const loaded = { id: "mx-1", aircraft_id: "a", kind: "annual", label: "Annual", meter: "tach", updated_at: "2026-11-01T10:00:00Z" };
  const db = {
    from: () => { const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: loaded, error: null }) }; return q; },
    rpc: async (name: string) => { calls.push(name); return { data: name === "can_edit_aircraft" ? true : { status: "ok", row: loaded }, error: null }; },
  } as unknown as Db;
  const r = await maintenance.markDone(db, { aircraftId: "a", userId: "owner" },
    { itemId: "mx-1", date: "2026-11-18", hours: null, recordCompletion: true, linkEntryId: "not-an-id" }, loaded.updated_at);
  assert.equal(r.status, "error");
  assert.ok(!calls.includes("mark_maintenance_done"), "nothing is written");
});

test("mark done fixture: a linked entry becomes the page that says so", () => {
  const c = file.cases.find((x) => x.name.startsWith("annual linked to the entry"))!;
  assert.ok(c.request.linkEntryId);
  assert.equal(c.expected.payload?.linkEntryId, c.request.linkEntryId);
  assert.equal(c.expected.item?.lastDone?.entryId, c.request.linkEntryId);
  assert.equal(c.expected.item?.lastDone?.pageId, "pg-af-13");
  const v = file.cases.find((x) => x.name.startsWith("a VOR check writes its own entry"))!;
  assert.equal(v.expected.payload?.linkEntryId, null);
  assert.equal(v.expected.item?.lastDone?.entryId, file.mutationId);
});
