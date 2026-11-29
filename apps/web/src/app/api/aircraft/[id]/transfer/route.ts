import { createSyncClient } from "@/lib/supabase/sync";
import { createServiceClient } from "@/lib/supabase/service";
import { lifecycleResponse, transferOwnedAircraft } from "@/lib/aircraftLifecycle";

// POST /api/aircraft/{id}/transfer  { newOwnerEmail, keepAccessAs: "viewer" | "none" }  (09 §4.13).
// Owner only, online only. → { ok, revokedRooms, revokedLinks, partial }.
export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSyncClient(req);
  const { data: { user } } = await supabase.auth.getUser();
  return lifecycleResponse(req, user, (u, body) => transferOwnedAircraft(supabase, createServiceClient, u, id, body));
}
