import { createSyncClient } from "@/lib/supabase/sync";
import { removeAircraftPrefix, removeBlobs } from "@/lib/storage";
import { deleteOwnedAircraft, lifecycleResponse } from "@/lib/aircraftLifecycle";

// DELETE /api/aircraft/{id}  { "confirmTail": "N734DM" }  (09 §4.13). Owner only, online only.
// Deletes the aircraft (rows cascade) and every stored file under it, as the web delete does.
export const runtime = "nodejs";
export const maxDuration = 60;

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSyncClient(req);
  const { data: { user } } = await supabase.auth.getUser();
  return lifecycleResponse(req, user, (u, body) =>
    deleteOwnedAircraft(supabase, u.id, id, body, { removeBlobs, removePrefix: removeAircraftPrefix }));
}
