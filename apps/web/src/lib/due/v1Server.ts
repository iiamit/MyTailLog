import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { DueInput, StatusBody } from "./engine";
import { dueSnapshot } from "./load";
import { v1StatusItems } from "./v1";
import type { StatusItem } from "@/lib/status";

export type V1Status = { snap: StatusBody; input: DueInput; items: StatusItem[] };

/** The signed-in user's id, looked up once per request (the v1 layout and its page both need it). */
const currentUserId = cache(async (): Promise<string | null> => {
  const { data } = await (await createClient()).auth.getUser();
  return data.user?.id ?? null;
});

/**
 * The v1 screens' status list for one aircraft, worked out by the due engine (M3): the same rows,
 * time zone and rules as v2 Status and the reminders. Built on the request-cached dueSnapshot, so the
 * v1 shell, the page under it and the v2 rail share one load and one computeStatus per request. Reads
 * through the signed-in caller's client (RLS). Null when the caller cannot see the aircraft, is signed
 * out, or a read fails (logged; the screens then say status is unavailable rather than guess).
 */
export async function v1StatusFor(aircraftId: string, userId?: string | null): Promise<V1Status | null> {
  try {
    const uid = userId ?? (await currentUserId());
    if (!uid) return null;
    const due = await dueSnapshot(aircraftId, uid);
    if (!due) return null;
    return { snap: due.snap, input: due.loaded.input, items: v1StatusItems(due.snap, due.loaded.input) };
  } catch (error) {
    console.error("v1 status could not be worked out", { aircraftId, error });
    return null;
  }
}
