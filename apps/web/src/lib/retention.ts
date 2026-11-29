import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";

export type RetentionResult = { changeLog: number; receipts: number; views: number; minSeqRetained: number | null };

const VIEW_DAYS = 730;

/** PostgREST's "no such function" (PGRST202) or Postgres's undefined_function (42883). */
const missingFunction = (error: { code?: string; message: string }) =>
  error.code === "PGRST202" || error.code === "42883" || /could not find the function/i.test(error.message);

/**
 * The daily retention pass (09 §5.4, §6), one call to prune_retention() (0131) with the service client:
 * record-room and mechanic-link views older than two years always go; superseded change_log entries past the
 * keep window and `ok` push receipts older than 90 days go only once their sync_retention flags are on. Each
 * row's latest change_log entry is always kept, so a cursor-0 pull still sees every live row.
 *
 * On a project where 0131 isn't applied yet (the web build shipped first), the function is missing: the old
 * two-year view trim runs instead, so view logs keep being trimmed. Any other failure is logged and returns
 * null: retention never blocks the rest of the daily job.
 */
export async function runRetention(svc: SupabaseClient<Database>, now = new Date()): Promise<RetentionResult | null> {
  const { data, error } = await svc.rpc("prune_retention", {});
  if (!error) return data as RetentionResult;
  if (!missingFunction(error)) {
    console.error(`[cron] retention failed: ${error.message}`);
    return null;
  }
  console.error("[cron] prune_retention missing (apply migration 0131); trimming view logs only");
  const before = new Date(now.getTime() - VIEW_DAYS * 86_400_000).toISOString();
  let views = 0;
  for (const table of ["record_room_view", "mechanic_link_view"] as const) {
    const { count, error: trimError } = await svc.from(table).delete({ count: "exact" }).lt("created_at", before);
    if (trimError) console.error(`[cron] ${table} trim failed: ${trimError.message}`);
    else views += count ?? 0;
  }
  return { changeLog: 0, receipts: 0, views, minSeqRetained: null };
}
