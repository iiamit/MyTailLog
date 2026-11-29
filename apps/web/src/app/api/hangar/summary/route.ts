import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { loadFleetStatus } from "@/lib/due/fleet";
import { hangarSummaryRow } from "@/lib/due/hangarSummary";

// GET /api/hangar/summary → { asOf, aircraft: [{ id, level, verdict, oldestOverdue, counts }], limit, truncated }
// The phones' Hangar (06 M-HANGAR-01, owner decision 8): every aircraft the caller can see, with the Verdict line, the
// worst status (overdue, due_soon, ok, unknown) and the item that lapsed longest ago, so the Hangar can sort by worst
// status and mark each row. The same computeStatus path as Status and the web hangar (loadFleetStatus: one query per
// table per chunk of aircraft, never one per aircraft). Read through RLS as the caller (Bearer session or cookie):
// the aircraft list and every status input are re-read under the caller's own access, so a stranger's aircraft never
// appears and a lost share drops out on the next call.
export const runtime = "nodejs";
const MAX = 200;

export async function GET(req: Request) {
  const supabase = await createSyncClient(req);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in.", code: "unauthorized" }, { status: 401 });
  const { data: fleet, error } = await supabase.from("aircraft").select("id").order("tail_number").limit(MAX + 1);
  if (error) return NextResponse.json({ error: "We could not load your hangar right now. Try again.", code: "hangar_failed" }, { status: 500 });
  const truncated = (fleet ?? []).length > MAX;
  const ids = (fleet ?? []).slice(0, MAX).map((a) => a.id);
  // A failed batch leaves every row "unknown" rather than failing the hangar: the list still opens.
  const statuses = await loadFleetStatus(supabase, ids, user.id).catch(() => null);
  // Only aircraft the status pass could still read under RLS (or every listed one when it failed as a whole).
  const visible = statuses ? ids.filter((id) => statuses.has(id)) : ids;
  const aircraft = visible.map((id) => hangarSummaryRow(id, statuses?.get(id)?.snap));
  return NextResponse.json(
    { asOf: new Date().toISOString(), aircraft, limit: MAX, truncated },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
