import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { createServiceClient } from "@/lib/supabase/service";
import { pullParams } from "@/lib/sync/pull";
import { pullV2 } from "@/lib/sync/v2";
import { noteSyncProtocol } from "@/lib/syncProtocolCount";

// GET /api/sync/v2/pull?cursor=<seq>&limit=<n≤1000>[&aircraftId=<uuid>]  (09 §5.1, §5.4)
// `aircraftId`: only that aircraft's changes. A phone that /sync/v2/access shows a new aircraft pulls it from
// cursor 0 this way; its account cursor stays put.
// → { changes, nextCursor, hasMore, serverTime, minAppVersion }
// → 410 { code: 'resync_required' } when the cursor predates pruned history:
//   the phone keeps its outbox, drops its mirror and pulls from 0.
export const runtime = "nodejs";

export async function GET(req: Request) {
  const supabase = await createSyncClient(req);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in.", code: "not_signed_in" }, { status: 401 });

  const { cursor, limit, aircraftId } = pullParams(req.url);
  if (aircraftId === null) return NextResponse.json({ error: "aircraftId must be an aircraft id.", code: "invalid" }, { status: 400 });
  // sync_retention is service-role only (0084). No row (or an error) means nothing was pruned.
  const { data: retention } = await createServiceClient().from("sync_retention").select("min_seq_retained").maybeSingle();
  // REL-06: this user counts toward today's v2 (native) total for the dated Capacitor sunset; never fails the pull.
  const [r] = await Promise.all([
    pullV2(supabase, user.id, cursor, limit, Number(retention?.min_seq_retained ?? 0), process.env.SYNC_MIN_APP_VERSION || null, aircraftId),
    noteSyncProtocol(supabase, user.id, "v2"),
  ]);
  return NextResponse.json(r.body, { status: r.status });
}
