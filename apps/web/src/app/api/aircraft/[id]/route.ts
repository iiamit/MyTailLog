import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { removeAircraftPrefix, removeBlobs } from "@/lib/storage";
import { deleteOwnedAircraft } from "@/lib/aircraftLifecycle";

// DELETE /api/aircraft/{id}  { "confirmTail": "N734DM" }  (09 §4.13). Owner only, online only.
// Deletes the aircraft (rows cascade) and every stored file under it, as the web delete does.
export const runtime = "nodejs";
export const maxDuration = 60;

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSyncClient(req);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in.", code: "unauthorized" }, { status: 401 });
  // JSON only: a cross-site form can't send it without a CORS preflight (the cookie fallback).
  const isJson = req.headers.get("content-type")?.toLowerCase().startsWith("application/json");
  const body = isJson ? await req.json().catch(() => null) : null;
  const r = await deleteOwnedAircraft(supabase, user.id, id, body, { removeBlobs, removePrefix: removeAircraftPrefix });
  if ("error" in r) return NextResponse.json({ error: r.error, code: r.code }, { status: r.status });
  return NextResponse.json(r);
}
