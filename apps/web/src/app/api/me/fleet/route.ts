import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { loadFleetStatus } from "@/lib/due/fleet";

// GET /api/me/fleet → { aircraft: [{ id, verdict }], limit, truncated }: each visible aircraft's verdict line for the aircraft switcher
// (W-SWITCH-01). Fetched when the switcher opens, so a page render never pays for the whole fleet. Read through RLS
// as the caller; an aircraft whose status can't be computed comes back with verdict null.
export const runtime = "nodejs";
const MAX = 40;

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in.", code: "unauthorized" }, { status: 401 });
  const { data: fleet, error } = await supabase.from("aircraft").select("id").order("tail_number").limit(MAX + 1);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // One past the cap tells the switcher that later aircraft (in the layout's own tail order) have no verdict here.
  const truncated = (fleet ?? []).length > MAX;
  const ids = (fleet ?? []).slice(0, MAX).map((a) => a.id);
  const statuses = await loadFleetStatus(supabase, ids, user.id).catch(() => null);
  const aircraft = ids.map((id) => ({ id, verdict: statuses?.get(id)?.snap.verdict.text ?? null }));
  return NextResponse.json({ aircraft, limit: MAX, truncated }, { headers: { "Cache-Control": "private, no-store" } });
}
