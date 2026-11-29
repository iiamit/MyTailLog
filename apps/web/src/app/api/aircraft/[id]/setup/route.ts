import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { markKindDone, pickSetupRequest, saveSetupMeters } from "@/lib/writes/setup";

// POST /api/aircraft/{id}/setup (06 M-HANGAR-03, the phone's first setup; online, never queued):
//   { meters: { tach?, hobbs? } }                   → today's manual reading
//   { item: { kind, date, correct? } }              → the last date of a seeded Part 91 item (annual, transponder,
//                                                     pitot_static, elt); never a future date
// → 204. The same lib/writes/setup functions the web's setup server actions call; editors and the owner only.
export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSyncClient(req);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in.", code: "unauthorized" }, { status: 401 });
  const { data: aircraft } = await supabase.from("aircraft").select("id").eq("id", id).maybeSingle();
  if (!aircraft) return NextResponse.json({ error: "Aircraft not found.", code: "not_found" }, { status: 404 });
  // A viewer can read the aircraft but never set it up (the writes would no-op under RLS; say so instead).
  const { data: canEdit } = await supabase.rpc("can_edit_aircraft", { target_aircraft: id });
  if (!canEdit) return NextResponse.json({ error: "You don't have edit access to this aircraft.", code: "forbidden" }, { status: 403 });

  const picked = pickSetupRequest(await req.json().catch(() => null));
  if ("error" in picked) return NextResponse.json({ error: picked.error, code: "bad_request" }, { status: 400 });

  const ctx = { aircraftId: id, userId: user.id };
  const r = "meters" in picked
    ? await saveSetupMeters(supabase, ctx, picked.meters)
    : await markKindDone(supabase, ctx, picked.item, { correct: picked.item.correct });
  if ("error" in r) return NextResponse.json({ error: r.error }, { status: r.httpStatus ?? 500 });
  return new NextResponse(null, { status: 204 });
}
