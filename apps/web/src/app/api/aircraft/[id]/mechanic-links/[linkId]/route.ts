import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { revokeLink } from "@/lib/mechanicLink";

// PATCH /api/aircraft/{id}/mechanic-links/{linkId} { revoke: true } (09 §4.12). Immediate and online.
export const runtime = "nodejs";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string; linkId: string }> }) {
  const { id, linkId } = await params;
  const supabase = await createSyncClient(req);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in.", code: "unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => null);
  if (!body || body.revoke !== true) return NextResponse.json({ error: "Nothing to change.", code: "invalid" }, { status: 400 });
  const { data: canEdit } = await supabase.rpc("can_edit_aircraft", { target_aircraft: id });
  if (canEdit !== true) return NextResponse.json({ error: "You don't have edit access to this aircraft.", code: "viewer_read_only" }, { status: 403 });
  // Revoking is one way and only through the RPC (0133); a revoked link is never reopened.
  const r = await revokeLink(supabase, id, linkId);
  if ("error" in r) return NextResponse.json({ error: r.error, code: r.code }, { status: r.status });
  return NextResponse.json({ id: r.id, revokedAt: r.revokedAt });
}
