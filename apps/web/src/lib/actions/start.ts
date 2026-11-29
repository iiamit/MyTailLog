"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { failMessage, type WriteCtx } from "@/lib/writes/entries";
import * as entries from "@/lib/writes/entries";
import * as setup from "@/lib/writes/setup";
import { DEFAULT_SEED_KINDS } from "@/lib/maintenance";

// Guided start (/aircraft/[id]/start). Thin wrappers over lib/writes, like every
// other action: the rules live there. The one judgment made here is that the
// owner explicitly confirming "this entry is my last annual" is what advances
// the forecast. No AI pass decides that (M3: unreviewed OCR never moves a
// compliance signal).

type Result = { ok: true } | { error: string };

async function session(aircraftId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, ctx: { aircraftId, userId: user?.id ?? "" } as WriteCtx };
}

function refresh(aircraftId: string) {
  for (const p of ["", "/start", "/status", "/maintenance", "/meters"]) revalidatePath(`/aircraft/${aircraftId}${p}`);
}

/** Step 1: today's meter readings. */
export async function saveStartHours(aircraftId: string, input: { tach: number | null; hobbs: number | null }): Promise<Result> {
  const { supabase, ctx } = await session(aircraftId);
  const r = await setup.saveSetupMeters(supabase, ctx, input);
  if ("error" in r) return { error: r.error };
  refresh(aircraftId);
  return { ok: true };
}

export type ExtractedEntry = {
  id: string;
  entry_date: string | null;
  tach: number | null;
  text: string;
};

/** The entries extraction produced for the page the owner just photographed. */
export async function pageEntries(aircraftId: string, pageId: string): Promise<ExtractedEntry[]> {
  const { supabase } = await session(aircraftId);
  const { data } = await supabase
    .from("log_entry")
    .select("id, entry_date, tach, description, work_performed")
    .eq("aircraft_id", aircraftId)
    .eq("page_id", pageId)
    .order("entry_date", { ascending: false, nullsFirst: false });
  return (data ?? []).map((e) => ({
    id: e.id,
    entry_date: e.entry_date,
    tach: e.tach,
    text: [e.description, e.work_performed].filter(Boolean).join(" · ").slice(0, 280),
  }));
}

export type MarkOptions = setup.MarkOptions;

/** Mark a seeded Part 91 item done (lib/writes/setup, shared with POST /api/aircraft/{id}/setup). */
async function markKindDone(aircraftId: string, kind: string, date: string, hours: number | null, opts: MarkOptions = {}): Promise<Result> {
  const { supabase, ctx } = await session(aircraftId);
  const r = await setup.markKindDone(supabase, ctx, { kind, date, hours }, opts);
  if ("error" in r) return { error: r.error };
  refresh(aircraftId);
  return { ok: true };
}

/** Step 2 (photo path): confirm the extracted entry and set the annual from it. */
export async function confirmAnnual(
  aircraftId: string,
  input: { entryId: string; date: string },
  opts: MarkOptions = {},
): Promise<Result> {
  if (!setup.validPastDate(input.date)) return { error: "Pick a valid date on or before today." };
  const { supabase, ctx } = await session(aircraftId);
  // The owner may correct the extracted date while choosing the annual. Save
  // that correction on the entry itself before using it for the forecast.
  const confirmed = await entries.update(supabase, ctx, { entryId: input.entryId, fields: { entry_date: input.date } });
  if (confirmed.status !== "ok") return { error: failMessage(confirmed) };
  const tach = typeof confirmed.row?.tach === "number" ? confirmed.row.tach : null;
  return markKindDone(aircraftId, "annual", input.date, tach, opts);
}

/** Step 2 (typed path), and step 3's optional dates for the other Part 91 items. */
export async function setItemDate(aircraftId: string, input: { kind: string; date: string }, opts: MarkOptions = {}): Promise<Result> {
  if (!DEFAULT_SEED_KINDS.includes(input.kind)) return { error: "Unknown item." };
  return markKindDone(aircraftId, input.kind, input.date, null, opts);
}
