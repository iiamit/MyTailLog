import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { createServiceClient } from "@/lib/supabase/service";
import { transferOwnedAircraft } from "@/lib/aircraftLifecycle";

// POST /api/aircraft/{id}/transfer  { newOwnerEmail, keepAccessAs: "viewer" | "none" }  (09 §4.13).
// Owner only, online only. → { ok, revokedRooms, revokedLinks, partial }.
export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSyncClient(req);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in.", code: "unauthorized" }, { status: 401 });
  const isJson = req.headers.get("content-type")?.toLowerCase().startsWith("application/json");
  const body = isJson ? await req.json().catch(() => null) : null;
  const r = await transferOwnedAircraft(supabase, createServiceClient, user, id, body);
  if ("error" in r) return NextResponse.json({ error: r.error, code: r.code }, { status: r.status });
  return NextResponse.json(r);
}
