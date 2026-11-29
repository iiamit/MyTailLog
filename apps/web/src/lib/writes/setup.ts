import { computeStatus, fmtDate } from "@/lib/due/engine";
import { loadDueInput } from "@/lib/due/load";
import { DEFAULT_SEED_KINDS } from "@/lib/maintenance";
import { typedAnswerMayMoveBack } from "@/lib/v2/setupStatus";
import { failMessage, type Db, type WriteCtx } from "./entries";
import * as maintenance from "./maintenance";
import * as meters from "./meters";
import { isIsoDate } from "./meters";

// First setup (W-SETUP-01 on the web, M-HANGAR-03 on the phones): today's meters and the dates of the seeded Part 91
// items. The web's server actions (setup/actions.ts, the v1 guided start) and POST /api/aircraft/{id}/setup (the
// native apps, bearer) both call these, so the phones write exactly what the web does.

export type SetupResult = { ok: true } | { error: string; httpStatus?: number };

/** Correcting an answer (setup's "Change"): an earlier date may replace the saved one only when that one is the
 *  owner's own typed answer, not a confirmed logbook entry or a recorded completion. */
export type MarkOptions = { correct?: boolean };

/** The latest calendar date it is anywhere on Earth right now (UTC+14). A phone caps setup dates at its own local
 *  day, which east of UTC is ahead of the UTC date just after midnight; the server must not refuse that "today". */
export function latestLocalToday(now = new Date()): string {
  return new Date(now.getTime() + 14 * 3_600_000).toISOString().slice(0, 10);
}

/** A real calendar date, on or before today somewhere ({@link latestLocalToday}). Future dates are refused. */
export function validPastDate(date: string, today = latestLocalToday()): boolean {
  const parsed = Date.parse(`${date}T00:00:00Z`);
  return isIsoDate(date) && Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === date && date <= today;
}

/** Today's meter readings: one manual reading dated today (the same write as the web's "Save meters"). */
export async function saveSetupMeters(supabase: Db, ctx: WriteCtx, input: { tach: number | null; hobbs: number | null }): Promise<SetupResult> {
  const r = await meters.addReading(supabase, ctx, { tach: input.tach, hobbs: input.hobbs });
  return r.status === "ok" ? { ok: true } : { error: failMessage(r), httpStatus: r.status === "error" ? r.httpStatus : 409 };
}

/** Mark a seeded Part 91 item done on a date, adding the defaults first if this aircraft predates seeding at enroll.
 *  Never moves last-done backward, except to correct the owner's own typed answer ({@link MarkOptions}). */
export async function markKindDone(
  supabase: Db,
  ctx: WriteCtx,
  input: { kind: string; date: string; hours?: number | null },
  opts: MarkOptions = {},
): Promise<SetupResult> {
  if (!DEFAULT_SEED_KINDS.includes(input.kind)) return { error: "Unknown item.", httpStatus: 400 };
  if (!validPastDate(input.date)) return { error: "Pick a valid date on or before today.", httpStatus: 400 };
  const seeded = await maintenance.seedStandard(supabase, ctx);
  if (seeded.status !== "ok") return { error: failMessage(seeded), httpStatus: seeded.status === "error" ? seeded.httpStatus : 409 };

  const { data: item } = await supabase
    .from("maintenance_item")
    .select("id, last_done_date")
    .eq("aircraft_id", ctx.aircraftId)
    .eq("kind", input.kind)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!item) return { error: "Couldn't find that item on this aircraft.", httpStatus: 404 };
  if (item.last_done_date && item.last_done_date > input.date) {
    if (!opts.correct) return { ok: true }; // already newer
    const [{ count, error: countError }, loaded] = await Promise.all([
      supabase.from("item_completion").select("id", { count: "exact", head: true }).eq("maintenance_item_id", item.id),
      loadDueInput(supabase, ctx.aircraftId, ctx.userId),
    ]);
    if (countError || !loaded) return { error: "Couldn't check where the saved date came from. Try again." };
    const last = computeStatus(loaded.input, loaded.today).items.find((i) => i.key === `mx:${item.id}`)?.lastDone ?? null;
    if (!typedAnswerMayMoveBack(last, count ?? 0)) {
      return {
        error: `The saved date, ${fmtDate(item.last_done_date)}, comes from a confirmed logbook record, so an earlier date can't replace it here. Open the item to correct that record.`,
        httpStatus: 409,
      };
    }
  }

  const r = await maintenance.markDone(supabase, ctx, { itemId: item.id, date: input.date, hours: input.hours ?? null });
  return r.status === "ok" ? { ok: true } : { error: failMessage(r), httpStatus: r.status === "error" ? r.httpStatus : 409 };
}

export type SetupRequest =
  | { meters: { tach: number | null; hobbs: number | null } }
  | { item: { kind: string; date: string; correct: boolean } };

const meterValue = (v: unknown): number | null | undefined =>
  v == null || v === "" ? null : typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

/** Validate the body of POST /api/aircraft/{id}/setup: `{ meters: { tach?, hobbs? } }` or `{ item: { kind, date, correct? } }`. */
export function pickSetupRequest(body: unknown): SetupRequest | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Expected meters or an item date." };
  const src = body as Record<string, unknown>;
  if ("meters" in src === "item" in src) return { error: "Send meters or an item date, one at a time." };
  if (src.meters !== undefined) {
    const m = src.meters as Record<string, unknown> | null;
    if (!m || typeof m !== "object") return { error: "Expected meters." };
    const tach = meterValue(m.tach);
    const hobbs = meterValue(m.hobbs);
    if (tach === undefined || hobbs === undefined) return { error: "Readings are zero or more." };
    if (tach == null && hobbs == null) return { error: "Enter the tach, the hobbs, or both." };
    return { meters: { tach, hobbs } };
  }
  const i = src.item as Record<string, unknown> | null;
  if (!i || typeof i !== "object") return { error: "Expected an item date." };
  if (typeof i.kind !== "string" || !DEFAULT_SEED_KINDS.includes(i.kind)) return { error: "Unknown item." };
  if (typeof i.date !== "string" || !validPastDate(i.date)) return { error: "Pick a valid date on or before today." };
  return { item: { kind: i.kind, date: i.date, correct: i.correct === true } };
}
