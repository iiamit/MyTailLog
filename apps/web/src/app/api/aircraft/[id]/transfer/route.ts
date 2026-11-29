import { createSyncClient } from "@/lib/supabase/sync";
import { createServiceClient } from "@/lib/supabase/service";
import { lifecycleResponse, transferOwnedAircraft } from "@/lib/aircraftLifecycle";
import { transferOrLeavePending, wantsPendingFallback } from "@/lib/pendingTransfer";
import { sendEmail } from "@/lib/email";

// POST /api/aircraft/{id}/transfer  { newOwnerEmail, keepAccessAs: "viewer" | "none", ifNoAccount?: "pending" }
// (09 §4.13). Owner only, online only. → { ok, revokedRooms, revokedLinks, partial }. With ifNoAccount: "pending",
// an email with no account gets a claimable pending transfer instead of 404 no_account (0195)
// → { ok, pending: true, expiresAt, emailSent }.
export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSyncClient(req);
  const { data: { user } } = await supabase.auth.getUser();
  return lifecycleResponse(req, user, (u, body) =>
    wantsPendingFallback(body)
      ? transferOrLeavePending(supabase, createServiceClient, u, id, body, sendEmail)
      : transferOwnedAircraft(supabase, createServiceClient, u, id, body));
}
