import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";

// PATCH /api/aircraft/{id}/mechanic-links/{linkId} { revoke: true } (09 §4.12). Immediate and online.
export const runtime = "nodejs";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string; linkId: string }> }) {
  const { id, linkId } = await params;
  const supabase = await createSyncClient(req);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in.", code: "unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => null);
  if (!body || body.revoke !== true) return NextResponse.json({ error: "Nothing to change.", code: "invalid" }, { status: 400 });
  const { data: canEdit } = await supabase.rpc("can_edit_aircraft", { target_aircraft: id });
  if (canEdit !== true) return NextResponse.json({ error: "You don't have edit access to this aircraft.", code: "viewer_read_only" }, { status: 403 });
  if (!UUID.test(linkId)) return NextResponse.json({ error: "Link not found.", code: "not_found" }, { status: 404 });
  // Revoking is one way and only through the RPC (0133); a revoked link is never reopened.
  const { data: link, error } = await supabase.rpc("revoke_mechanic_link", { p_aircraft: id, p_link: linkId });
  if (error) return NextResponse.json({ error: error.message, code: "failed" }, { status: 500 });
  if (!link) return NextResponse.json({ error: "Link not found.", code: "not_found" }, { status: 404 });
  return NextResponse.json({ id: linkId, revokedAt: link.revokedAt });
}
