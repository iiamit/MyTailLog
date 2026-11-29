import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { getAircraftRole, canEditRole } from "@/lib/access";
import { loadRailSectionCounts } from "@/lib/v2/rail";

// GET /api/aircraft/{id}/rail → the SectionTab counts that StatusSnapshot.counts does not carry (03 §13):
// {pages, booksWithPages, confirmedEntries, trackedItems, appliedAds, equipment, suggestionsWaiting, documents,
// liveLinks, people}. Cheap counts only, no due-engine run, so a client can refresh the rail after a write or on
// focus. Reads through RLS as the caller: viewers get the counts, strangers a 404.
export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSyncClient(req);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in.", code: "unauthorized" }, { status: 401 });

  const { data: aircraft } = await supabase.from("aircraft").select("id, owner_id").eq("id", id).maybeSingle();
  if (!aircraft) return NextResponse.json({ error: "Aircraft not found.", code: "not_found" }, { status: 404 });

  const role = await getAircraftRole(supabase, id, aircraft.owner_id);
  const counts = await loadRailSectionCounts(supabase, id, { isOwner: role === "owner", canEdit: canEditRole(role) });
  return NextResponse.json(counts, { headers: { "Cache-Control": "private, no-store" } });
}
