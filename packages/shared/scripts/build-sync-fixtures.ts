// Sync fixtures (fixtures/README.md): writes packages/shared/fixtures/mutations.json (the mutation catalogue the Kotlin
// core generates MutationCatalogue.kt from), sync-columns.json (the payload-key to
// column table the conflict diff and the Keep both check use) and sync-conflicts.json (yours/theirs cases run through
// the TypeScript rules). The Kotlin core generates its column table from sync-columns.json at build time and runs every
// case in sync-conflicts.json (apps/core/sync ConflictFixturesTest). Never edit the JSON by hand.
//   cd apps/web && node --import tsx ../../packages/shared/scripts/build-sync-fixtures.ts [--check]
// --check exits 1 when a committed file differs (apps/web/test/sync-fixtures.test.ts does the same).
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ALWAYS_SEND, COLUMN_ALIAS, ID_KEY, MAX_MUTATIONS, MUTATIONS, MUTATION_TYPES, NESTED, baseFieldsFor, canKeepBoth, conflictDiff,
  isAnyRole, isOnlineOnly, keepBothPayload, keepBothVerified, type MutationType,
} from "../../../apps/web/src/lib/sync/mutations";

const FIXTURES = new URL("../fixtures/", import.meta.url);
const ALGO_VERSION = 1;

type Row = Record<string, unknown>;
type Case = { name: string; type: MutationType; payload: Row; baseRow: Row; serverRow: Row };

const reading = (o: Row = {}): Row => ({
  id: "r1", aircraft_id: "ac-n734dm", reading_date: "2026-11-10", tach: 4212.4, hobbs: null, airframe: null,
  source: "manual", updated_at: "2026-11-10T18:00:00.000Z", ...o,
});
const item = (o: Row = {}): Row => ({
  id: "mx1", aircraft_id: "ac-n734dm", kind: "annual", label: "Annual inspection (91.409)", regulatory: true,
  interval_months: 12, interval_hours: null, last_done_date: "2025-11-14", last_done_hours: 4100.2, meter: "tach",
  updated_at: "2025-11-14T20:00:00.000Z", ...o,
});
const component = (o: Row = {}): Row => ({
  id: "c1", aircraft_id: "ac-n734dm", kind: "propeller", serial_number: "ED1234", install_date: "2019-05-02",
  removal_date: null, updated_at: "2026-01-04T12:00:00.000Z", ...o,
});
const squawk = (o: Row = {}): Row => ({
  id: "s1", aircraft_id: "ac-n734dm", description: "Left brake soft", severity: "minor", status: "open",
  reported_at: "2026-11-12T09:00:00.000Z", resolved_at: null, resolved_log_entry_id: null, resolution_notes: null,
  updated_at: "2026-11-12T09:00:00.000Z", ...o,
});
const entry = (o: Row = {}): Row => ({
  id: "e1", aircraft_id: "ac-n734dm", logbook_id: "lb1", entry_date: "2026-11-01", tach: 4201.0, hobbs: null,
  description: "Oil and filter change", owner_confirmed: false, trust: "ai_read", updated_at: "2026-11-02T08:00:00.000Z", ...o,
});
const later = "2026-11-18T09:12:00.000Z";

const cases: Case[] = [
  {
    name: "reading.update: both moved the date to different days, so Keep both is not offered",
    type: "reading.update",
    payload: { readingId: "r1", date: "2026-11-12", tach: 4212.4 },
    baseRow: reading(),
    serverRow: reading({ reading_date: "2026-11-11", updated_at: later }),
  },
  {
    name: "reading.update: they corrected the date, I corrected tach; Keep both re-sends tach only",
    type: "reading.update",
    payload: { readingId: "r1", date: "2026-11-10", tach: 4214.8 },
    baseRow: reading(),
    serverRow: reading({ reading_date: "2026-11-11", updated_at: later }),
  },
  {
    name: "reading.update: I corrected the date, they corrected tach; the date lands on reading_date",
    type: "reading.update",
    payload: { readingId: "r1", date: "2026-11-09", tach: 4212.4 },
    baseRow: reading(),
    serverRow: reading({ tach: 4213.0, updated_at: later }),
  },
  {
    name: "mx.complete: both recorded a different last-done date and hours",
    type: "mx.complete",
    payload: { itemId: "mx1", date: "2026-11-15", hours: 4214.0, description: "Annual inspection", signature: "J. Smith A&P 1234567", logbookId: "lb1" },
    baseRow: item(),
    serverRow: item({ last_done_date: "2026-11-14", last_done_hours: 4213.5, updated_at: later }),
  },
  {
    name: "mx.complete: they renamed the item; my completion and its log entry fields are kept",
    type: "mx.complete",
    payload: { itemId: "mx1", date: "2026-11-15", hours: 4214.0, description: "Annual inspection", signature: "J. Smith A&P 1234567", logbookId: "lb1" },
    baseRow: item(),
    serverRow: item({ label: "Annual", updated_at: later }),
  },
  {
    // The server treats a missing `hours` as "no hours" and nulls last_done_hours, so Keep both must re-send it even
    // though it equals the base (ALWAYS_SEND). Dropping it would clear the hours the owner recorded.
    name: "mx.complete: my hours equal the base hours, they renamed the item; hours are still re-sent",
    type: "mx.complete",
    payload: { itemId: "mx1", date: "2026-11-15", hours: 4100.2, description: "Annual inspection", signature: "J. Smith A&P 1234567", logbookId: "lb1" },
    baseRow: item(),
    serverRow: item({ label: "Annual", updated_at: later }),
  },
  {
    name: "mx.complete: my hours equal the base hours, they recorded other hours; Keep both is not offered",
    type: "mx.complete",
    payload: { itemId: "mx1", date: "2026-11-15", hours: 4100.2, description: "Annual inspection", signature: "J. Smith A&P 1234567", logbookId: "lb1" },
    baseRow: item(),
    serverRow: item({ last_done_hours: 4213.5, updated_at: later }),
  },
  {
    name: "squawk.resolve: my notes equal the base notes, they changed the notes; Keep both is not offered",
    type: "squawk.resolve",
    payload: { squawkId: "s1", resolvedAt: "2026-11-16T10:00:00.000Z", resolutionNotes: "Bled the brakes" },
    baseRow: squawk({ resolution_notes: "Bled the brakes" }),
    serverRow: squawk({ resolution_notes: "Replaced brake pads", updated_at: later }),
  },
  {
    name: "component.remove: both set a different removal date",
    type: "component.remove",
    payload: { componentId: "c1", date: "2026-11-16" },
    baseRow: component(),
    serverRow: component({ removal_date: "2026-11-14", updated_at: later }),
  },
  {
    name: "component.remove: they corrected the serial; my removal date is kept",
    type: "component.remove",
    payload: { componentId: "c1", date: "2026-11-16", entryId: "e9" },
    baseRow: component(),
    serverRow: component({ serial_number: "ED1243", updated_at: later }),
  },
  {
    name: "squawk.resolve: both resolved it, at different times and with different notes",
    type: "squawk.resolve",
    payload: { squawkId: "s1", resolvedAt: "2026-11-16T10:00:00.000Z", resolutionNotes: "Replaced brake pads", resolvedEntryId: "e9" },
    baseRow: squawk(),
    serverRow: squawk({ status: "resolved", resolved_at: "2026-11-15T16:30:00.000Z", resolution_notes: "Bled the brakes", updated_at: later }),
  },
  {
    name: "squawk.resolve: they reworded the description; my resolution is kept",
    type: "squawk.resolve",
    payload: { squawkId: "s1", resolvedAt: "2026-11-16T10:00:00.000Z", resolutionNotes: "Replaced brake pads" },
    baseRow: squawk(),
    serverRow: squawk({ description: "Left brake soft, pulls left", updated_at: later }),
  },
  {
    name: "entry.confirm: they fixed the description while I confirmed it",
    type: "entry.confirm",
    payload: { entryId: "e1", confirmed: true },
    baseRow: entry(),
    serverRow: entry({ description: "Oil and filter change, 8 qt", updated_at: later }),
  },
  {
    name: "entry.confirm: we both confirmed it; re-sending the same value overwrites nothing",
    type: "entry.confirm",
    payload: { entryId: "e1", confirmed: true },
    baseRow: entry(),
    serverRow: entry({ owner_confirmed: true, updated_at: later }),
  },
  {
    name: "entry.update: nested fields; they changed tach, I changed the description",
    type: "entry.update",
    payload: { entryId: "e1", fields: { description: "Oil change, 8 qt Aeroshell", tach: 4201.0 } },
    baseRow: entry(),
    serverRow: entry({ tach: 4201.3, updated_at: later }),
  },
  {
    name: "squawk.update: a field the server row lacks can't be checked, so Keep both is not offered",
    type: "squawk.update",
    payload: { squawkId: "s1", description: "Left brake soft", nonesuch: 5 },
    baseRow: squawk(),
    serverRow: squawk({ severity: "grounding", updated_at: later }),
  },
];

export function build(): Record<string, string> {
  const columns = {
    rule: "09 §5.5 (lib/sync/mutations.ts COLUMN_ALIAS, ALWAYS_SEND, mineFields)",
    algoVersion: ALGO_VERSION,
    idKey: ID_KEY.source,
    nested: NESTED,
    columnAlias: COLUMN_ALIAS,
    alwaysSend: ALWAYS_SEND,
  };
  const names = new Set<string>();
  const conflicts = {
    rule: "09 §5.5 (lib/sync/mutations.ts conflictDiff, canKeepBoth, keepBothPayload, baseFieldsFor, keepBothVerified)",
    algoVersion: ALGO_VERSION,
    cases: cases.map((c) => {
      if (names.has(c.name)) throw new Error(`duplicate case "${c.name}"`);
      names.add(c.name);
      const diffs = conflictDiff(c.type, c.payload, c.baseRow, c.serverRow);
      const ok = canKeepBoth(diffs);
      const merged = keepBothPayload(c.type, c.payload, c.baseRow);
      const mergedBase = baseFieldsFor(c.type, merged, c.baseRow);
      const naiveBase = baseFieldsFor(c.type, c.payload, c.baseRow);
      return {
        name: c.name,
        input: { type: c.type, payload: c.payload, baseRow: c.baseRow, serverRow: c.serverRow },
        expected: {
          diffs,
          canKeepBoth: ok,
          keepBoth: ok ? { payload: merged, baseFields: mergedBase, serverAccepts: keepBothVerified(c.type, merged, mergedBase, c.serverRow) } : null,
          // Re-sending the whole payload as "keep both" (what the phone did before COR-03): the server must refuse
          // whenever it would overwrite a field the other person moved.
          naiveKeepBoth: { baseFields: naiveBase, serverAccepts: keepBothVerified(c.type, c.payload, naiveBase, c.serverRow) },
        },
      };
    }),
  };
  // The mutation catalogue (TST-07): the Kotlin core generates MutationCatalogue.kt from this file at build time.
  const mutations = {
    rule: "09 §5.3 mutation catalogue (lib/sync/mutations.ts MUTATIONS, MAX_MUTATIONS)",
    algoVersion: ALGO_VERSION,
    maxPerPush: MAX_MUTATIONS,
    types: Object.fromEntries(MUTATION_TYPES.map((t) => [t, { base: MUTATIONS[t].base, online: isOnlineOnly(t), anyRole: isAnyRole(t) }])),
  };
  return {
    "sync-columns.json": JSON.stringify(columns, null, 2) + "\n",
    "sync-conflicts.json": JSON.stringify(conflicts, null, 2) + "\n",
    "mutations.json": JSON.stringify(mutations, null, 2) + "\n",
  };
}

export function stale(): string[] {
  return Object.entries(build()).filter(([file, text]) => {
    try { return readFileSync(new URL(file, FIXTURES), "utf8").replace(/\r\n/g, "\n") !== text; } catch { return true; }
  }).map(([file]) => file);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes("--check")) {
    const bad = stale();
    if (bad.length) { console.error(`Stale fixtures: ${bad.join(", ")}. Run the generator.`); process.exit(1); }
  } else {
    for (const [file, text] of Object.entries(build())) writeFileSync(new URL(file, FIXTURES), text);
  }
}
