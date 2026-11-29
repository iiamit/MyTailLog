import { refreshGaps } from "@/lib/writes/gaps";
import type { Db } from "@/lib/writes";

// The nightly gap pass (09 §6, 03:00 UTC): re-run detection for every aircraft,
// so a gap whose confirming write skipped detection, or a rule change, still
// settles. Runs with the SERVICE client from /api/cron/gaps (CRON_SECRET).
// Work is cut into a time budget: the answer carries `next`, the last aircraft
// done, and the caller (.github/workflows/gaps-nightly.yml) calls again with
// ?after=<next> until it is null.

const BATCH = 100;
const ZERO_ID = "00000000-0000-0000-0000-000000000000";
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function runGapPass(
  db: Db,
  opts: { after?: string | null; budgetMs: number; now?: () => number; refresh?: (db: Db, aircraftId: string) => Promise<void> },
): Promise<{ processed: number; next: string | null }> {
  const now = opts.now ?? Date.now;
  const refresh = opts.refresh ?? refreshGaps;
  const started = now();
  let cursor = opts.after && UUID.test(opts.after) ? opts.after : ZERO_ID;
  let processed = 0;
  for (;;) {
    const { data, error } = await db.from("aircraft").select("id").gt("id", cursor).order("id").limit(BATCH);
    if (error) throw new Error(error.message);
    const ids = (data ?? []).map((a) => a.id as string);
    for (const id of ids) {
      if (now() - started >= opts.budgetMs) return { processed, next: cursor };
      await refresh(db, id);
      processed++;
      cursor = id;
    }
    if (ids.length < BATCH) return { processed, next: null };
  }
}
