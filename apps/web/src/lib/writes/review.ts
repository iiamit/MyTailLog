import { refreshGaps } from "./gaps";
import type { Db } from "./entries";

// The review desk's batch confirm and its undo (W-BOOKS-03) run as single RPCs
// (confirm_review_entries, undo_review_confirmation). Both change which
// entries are confirmed, so gap detection (09 §3.8 rule 4) runs after them,
// as it does after every other confirm path (entries.ts withGaps).

type RpcResult = { data: unknown; error: { message: string } | null };

export async function confirmReviewEntries(
  supabase: Db,
  aircraftId: string,
  args: { p_page: string | null; p_book: string | null; p_page_base: string | null; p_writes: Record<string, unknown>[]; p_whole: boolean },
): Promise<RpcResult> {
  const r = (await supabase.rpc("confirm_review_entries", { p_aircraft: aircraftId, ...args })) as RpcResult;
  if (!r.error && (r.data as { status?: string } | null)?.status === "ok") await refreshGaps(supabase, aircraftId);
  return r;
}

export async function undoReviewConfirmation(
  supabase: Db,
  aircraftId: string,
  args: { p_entries: Record<string, string>; p_pages: Record<string, string> },
): Promise<RpcResult> {
  const r = (await supabase.rpc("undo_review_confirmation", { p_aircraft: aircraftId, ...args })) as RpcResult;
  if (!r.error) await refreshGaps(supabase, aircraftId);
  return r;
}
