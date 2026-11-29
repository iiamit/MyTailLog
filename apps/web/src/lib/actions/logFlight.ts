"use server";

import { revalidatePath } from "next/cache";
import { failMessage } from "@/lib/writes/entries";
import * as meters from "@/lib/writes/meters";
import * as oil from "@/lib/writes/oil";
import { writeSession } from "@/lib/v2/session";
import { lowerReading, validateFlight } from "@/lib/v2/logFlight";
import { computeStatus } from "@/lib/due/engine";
import { loadDueInput } from "@/lib/due/load";

// W-ADD-01 Log a flight / Add oil, from the Add menu's dialog. Thin wrappers over lib/writes (CONTRACT §4): the
// rules and validation live there. Every countdown reads these rows, so a save revalidates the whole binder and
// the open board refreshes without a reload.

export type LogFlightResult =
  | { ok: true }
  | { ok: false; error: string; lower?: { meter: "tach" | "hobbs"; last: number; asOf: string | null } };

export async function logFlight(
  aircraftId: string,
  input: { date: string; tach: number | null; hobbs: number | null; quarts: number; saveAnyway: boolean },
): Promise<LogFlightResult> {
  const { supabase, user, ctx } = await writeSession(aircraftId);
  if (!user) return { ok: false, error: "Not signed in." };
  const invalid = validateFlight(input);
  if (invalid) return { ok: false, error: invalid };
  if (!input.saveAnyway) {
    // Checked again here: the dialog's last reading may be stale when another device logged a flight meanwhile.
    const loaded = await loadDueInput(supabase, aircraftId, user.id).catch(() => null);
    const lower = loaded ? lowerReading(computeStatus(loaded.input, loaded.today).meters, input) : null;
    if (lower) return { ok: false, error: "lower", lower };
  }
  const r = await meters.addReading(supabase, ctx, { date: input.date, tach: input.tach, hobbs: input.hobbs });
  if (r.status !== "ok") return { ok: false, error: failMessage(r) };
  if (input.quarts > 0) {
    const o = await oil.addTopOff(supabase, ctx, { date: input.date, quarts: input.quarts, tach: input.tach, hobbs: input.hobbs });
    if (o.status !== "ok") {
      revalidatePath(`/aircraft/${aircraftId}`, "layout");
      return { ok: false, error: `The reading was saved, but the oil wasn't: ${failMessage(o)} Add it from Aircraft › Oil.` };
    }
  }
  revalidatePath(`/aircraft/${aircraftId}`, "layout");
  return { ok: true };
}

export async function addOilOnly(aircraftId: string, input: { date: string; quarts: number }): Promise<LogFlightResult> {
  const { supabase, user, ctx } = await writeSession(aircraftId);
  if (!user) return { ok: false, error: "Not signed in." };
  if (!(input.quarts > 0)) return { ok: false, error: "Enter how many quarts you added." };
  const o = await oil.addTopOff(supabase, ctx, { date: input.date, quarts: input.quarts });
  if (o.status !== "ok") return { ok: false, error: failMessage(o) };
  revalidatePath(`/aircraft/${aircraftId}`, "layout");
  return { ok: true };
}
