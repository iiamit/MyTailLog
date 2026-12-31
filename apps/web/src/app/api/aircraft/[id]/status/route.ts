import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { loadDueSnapshot } from "@/lib/due/load";

// GET /api/aircraft/{id}/status[?fresh=1] → StatusSnapshot (09 §4.2, 4.3).
// Reads through RLS as the caller, so viewers get the status and strangers a 404.
// Reuses tables only while the caller, change_log seq and day are unchanged;
// aircraft access is checked on every request. No service-role snapshot reads.
// `fresh` remains accepted; change_log invalidates cached inputs after writes.
export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSyncClient(req);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in.", code: "unauthorized" }, { status: 401 });

  try {
    const snapshot = await loadDueSnapshot(supabase, id, user.id);
    if (!snapshot) return NextResponse.json({ error: "Aircraft not found.", code: "not_found" }, { status: 404 });
    return NextResponse.json(
      { ...snapshot.snap, computedAt: new Date().toISOString(), inputsSeq: snapshot.loaded.inputsSeq },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json({ error: "We could not work out what is due right now. Try again.", code: "status_failed" }, { status: 500 });
  }
}
