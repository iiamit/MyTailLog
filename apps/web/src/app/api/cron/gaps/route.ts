import { cronDenied, json } from "@/lib/cronAuth";
import { createServiceClient } from "@/lib/supabase/service";
import { runGapPass, UUID } from "@/lib/gapPass";
import type { Db } from "@/lib/writes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// POST /api/cron/gaps[?after=<aircraft id>] — the nightly gap pass (09 §6).
// Called by .github/workflows/gaps-nightly.yml with Bearer CRON_SECRET; answers
// { processed, next } and is called again with ?after=<next> until next is null.
export async function POST(req: Request) {
  const denied = cronDenied(req);
  if (denied) return denied;
  const after = new URL(req.url).searchParams.get("after");
  if (after && !UUID.test(after)) return json({ error: "after must be an aircraft id" }, 400);
  try {
    // Leaves headroom under maxDuration for the last aircraft and the response.
    return json(await runGapPass(createServiceClient() as unknown as Db, { after, budgetMs: 240_000 }));
  } catch (error) {
    return json({ error: (error as Error).message }, 500);
  }
}
