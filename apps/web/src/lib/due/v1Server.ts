import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { computeStatus, type DueInput, type StatusBody } from "./engine";
import { loadDueInput } from "./load";
import { v1StatusItems } from "./v1";
import type { StatusItem } from "@/lib/status";

export type V1Status = { snap: StatusBody; input: DueInput; items: StatusItem[] };

/**
 * The v1 screens' status list for one aircraft, worked out by the due engine (M3): the same rows,
 * time zone and rules as v2 Status and the reminders. Reads through the caller's client (RLS).
 * Null when the caller cannot see the aircraft, is signed out, or a read fails (the screens then
 * say status is unavailable rather than guess).
 */
export async function v1StatusFor(supabase: SupabaseClient<Database>, aircraftId: string, userId?: string | null): Promise<V1Status | null> {
  try {
    const uid = userId ?? (await supabase.auth.getUser()).data.user?.id;
    if (!uid) return null;
    const loaded = await loadDueInput(supabase, aircraftId, uid);
    if (!loaded) return null;
    const snap = computeStatus(loaded.input, loaded.today);
    return { snap, input: loaded.input, items: v1StatusItems(snap, loaded.input) };
  } catch {
    return null;
  }
}
