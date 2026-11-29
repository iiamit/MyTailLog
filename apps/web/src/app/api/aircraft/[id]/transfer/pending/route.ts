import { createSyncClient } from "@/lib/supabase/sync";
import { lifecycleResponse } from "@/lib/aircraftLifecycle";
import { cancelPendingTransfer, createPendingTransfer } from "@/lib/pendingTransfer";
import { sendEmail } from "@/lib/email";

// POST   /api/aircraft/{id}/transfer/pending  { newOwnerEmail, keepAccessAs: "viewer" | "none" }
//        → { ok, pending: true, expiresAt, emailSent }. Leaves a transfer the buyer claims after signing up (0195).
// DELETE /api/aircraft/{id}/transfer/pending  → { ok, cancelled }.
// Owner only, online only, like POST /api/aircraft/{id}/transfer (09 §4.13).
export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSyncClient(req);
  const { data: { user } } = await supabase.auth.getUser();
  return lifecycleResponse(req, user, (u, body) => createPendingTransfer(supabase, u, id, body, sendEmail));
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSyncClient(req);
  const { data: { user } } = await supabase.auth.getUser();
  return lifecycleResponse(req, user, (u) => cancelPendingTransfer(supabase, u.id, id));
}
