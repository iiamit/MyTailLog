import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Preferences } from "@/lib/database.types";
import { buildMapModel, todayIn, type MapInput, type MapModel } from "@/lib/mapModel";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { DUE_AIRCRAFT_COLUMNS, DUE_TABLE_COLUMNS } from "./columns";
import { computeStatus } from "@/lib/due/engine";

export type LoadedDueInput = {
  /** The due engine's rows plus the map's extra columns and gaps (lib/mapModel.ts MapInput). */
  input: MapInput;
  today: string;
  inputsSeq: number;
  preferences: Preferences | null;
};

type DueTables = Omit<MapInput, "aircraft" | "record_room">;
type DueHead = Omit<LoadedDueInput, "input"> & {
  aircraft: MapInput["aircraft"];
  record_room: NonNullable<MapInput["record_room"]>;
  /** False when the change_log seq could not be read: the load then bypasses the cache (no stale reuse, no store). */
  seqKnown?: boolean;
};

/** Supabase caps result sets; page through so long histories are not cut off. */
async function pageAll<T>(supabase: SupabaseClient<Database>, id: string, table: string, columns: string): Promise<T[]> {
  const out: T[] = [];
  for (let start = 0; ; start += 1000) {
    // Table names vary, so the typed builder cannot check this select; the engine's row types do.
    const { data, error } = await supabase.from(table as "maintenance_item").select(columns)
      .eq("aircraft_id", id).order("id").range(start, start + 999);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) return out;
  }
}

/**
 * The cheap part of a load: the aircraft row (the RLS gate), the caller's profile, the newest change_log seq and the
 * record rooms. record_room has no change_log trigger, so it is always read fresh, never cached.
 */
async function loadDueHead(supabase: SupabaseClient<Database>, id: string, userId: string): Promise<DueHead | null> {
  const { data: aircraft } = await supabase.from("aircraft")
    .select(DUE_AIRCRAFT_COLUMNS)
    .eq("id", id).maybeSingle();
  if (!aircraft) return null;
  const [profile, seq, record_room] = await Promise.all([
    supabase.from("profile").select("time_zone, preferences").eq("id", userId).maybeSingle(),
    supabase.from("change_log").select("seq").eq("aircraft_id", id).order("seq", { ascending: false }).limit(1).maybeSingle(),
    // Viewers cannot read record rooms (RLS); for them a buyer room does not set the situation.
    pageAll<NonNullable<MapInput["record_room"]>[number]>(supabase, id, "record_room", DUE_TABLE_COLUMNS.record_room).catch(() => []),
  ]);
  return {
    aircraft: aircraft as unknown as MapInput["aircraft"],
    record_room,
    today: todayIn(profile.data?.time_zone),
    inputsSeq: Number(seq.data?.seq ?? 0),
    seqKnown: !seq.error,
    preferences: (profile.data?.preferences as Preferences | null | undefined) ?? null,
  };
}

/** The expensive part: every row of the 15 tables change_log tracks for this aircraft. */
async function loadDueTables(supabase: SupabaseClient<Database>, id: string): Promise<DueTables> {
  const all = (table: keyof typeof DUE_TABLE_COLUMNS) => pageAll<unknown>(supabase, id, table, DUE_TABLE_COLUMNS[table]);
  const [
    maintenance_item, ad_compliance, document, item_completion, log_entry, logbook, page, hours_reading,
    meter_reset, planned_visit, planned_visit_item, service_provider, visit_suggestion_dismissal, squawk, logbook_gap,
  ] = await Promise.all([
    all("maintenance_item"), all("ad_compliance"), all("document"), all("item_completion"), all("log_entry"),
    all("logbook"), all("page"), all("hours_reading"), all("meter_reset"), all("planned_visit"),
    all("planned_visit_item"), all("service_provider"), all("visit_suggestion_dismissal"), all("squawk"), all("logbook_gap"),
  ]);
  return {
    maintenance_item, ad_compliance, document, item_completion, log_entry, logbook, page, hours_reading,
    meter_reset, planned_visit, planned_visit_item, service_provider, visit_suggestion_dismissal, squawk, logbook_gap,
  } as unknown as DueTables;
}

function assemble(head: DueHead, tables: DueTables): LoadedDueInput {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- seqKnown is a cache hint, not engine input
  const { aircraft, record_room, seqKnown: _seqKnown, ...rest } = head;
  return { input: { aircraft, ...tables, record_room } as MapInput, ...rest };
}

/**
 * Every row the due engine reads for one aircraft, through RLS as the caller (09 §4.2). Shared by
 * GET /api/aircraft/[id]/status and the v2 Status screens so both compute from the same inputs.
 * Returns null when the caller cannot see the aircraft; throws when a table read fails.
 */
export async function loadDueInput(supabase: SupabaseClient<Database>, id: string, userId: string): Promise<LoadedDueInput | null> {
  const head = await loadDueHead(supabase, id, userId);
  return head ? assemble(head, await loadDueTables(supabase, id)) : null;
}

// --- Cross-request cache (WEB-16) ----------------------------------------------
//
// Every write to a table the engine reads appends to change_log while holding one advisory lock until commit
// (lock_change_publication), so an aircraft's newest seq moves on every change and seq order is commit order. A
// cached load is reused only while that seq, the caller, the caller's "today" and the record rooms are unchanged.
// The aircraft row is read on every request first, so a caller who lost access still gets null. Entries also expire
// after a few minutes, and the cache is per process.
//
// Cached objects are shared between requests: callers treat input, snap and the map model as read-only
// (test/due-cache.test.ts checks that the engine and the map model do not mutate their input).

export type DueSnapshot = {
  loaded: LoadedDueInput;
  snap: ReturnType<typeof computeStatus>;
  /** buildMapModel(loaded.input, loaded.today) with default options, built once per cached load. */
  model: () => MapModel;
};

type CacheEntry = { at: number; tables: DueTables; snap?: DueSnapshot["snap"]; model?: MapModel };

export type DueCacheDeps = {
  head: (supabase: SupabaseClient<Database>, id: string, userId: string) => Promise<DueHead | null>;
  tables: (supabase: SupabaseClient<Database>, id: string) => Promise<DueTables>;
  now: () => number;
  max: number;
  ttlMs: number;
};

export function createDueCache(deps: Partial<DueCacheDeps> = {}) {
  const d: DueCacheDeps = { head: loadDueHead, tables: loadDueTables, now: Date.now, max: 24, ttlMs: 5 * 60_000, ...deps };
  const entries = new Map<string, CacheEntry>();
  const scope = (id: string, userId: string) => `${id}|${userId}|`;

  async function load(supabase: SupabaseClient<Database>, id: string, userId: string): Promise<DueSnapshot | null> {
    const head = await d.head(supabase, id, userId);
    if (!head) return null;
    if (head.seqKnown === false) {
      // Without the seq a write could not invalidate the entry, so read fresh and keep nothing.
      const loaded = assemble(head, await d.tables(supabase, id));
      const snap = computeStatus(loaded.input, loaded.today);
      let model: MapModel | undefined;
      return { loaded, snap, model: () => (model ??= buildMapModel(loaded.input, loaded.today)) };
    }
    const key = scope(id, userId) + JSON.stringify([head.inputsSeq, head.today, head.record_room]);
    const now = d.now();
    let entry = entries.get(key);
    if (entry && now - entry.at > d.ttlMs) entry = undefined;
    if (entry) {
      // Most recently used moves to the back, so eviction drops the least recently used.
      entries.delete(key);
      entries.set(key, entry);
    } else {
      entry = { at: now, tables: await d.tables(supabase, id) };
      // Older seqs for this aircraft and caller can never match again.
      for (const k of [...entries.keys()]) if (k.startsWith(scope(id, userId))) entries.delete(k);
      entries.set(key, entry);
      while (entries.size > d.max) entries.delete(entries.keys().next().value as string);
    }
    const e = entry;
    const loaded = assemble(head, e.tables);
    e.snap ??= computeStatus(loaded.input, loaded.today);
    return { loaded, snap: e.snap, model: () => (e.model ??= buildMapModel(loaded.input, loaded.today)) };
  }

  return { load, size: () => entries.size };
}

const processCache = createDueCache();

/** Reuse the same cache with a request's authenticated client, including native Bearer sessions. */
export const loadDueSnapshot = processCache.load;

/**
 * One engine run per request, shared by the v2 layout's rail and the Status screens so their counts always agree
 * (W-STATUS-01), and reused across requests until the aircraft's change_log seq moves. Null when the caller cannot
 * see the aircraft; throws when a read fails.
 */
export const dueSnapshot = cache(async (id: string, userId: string): Promise<DueSnapshot | null> =>
  loadDueSnapshot(await createClient(), id, userId));
