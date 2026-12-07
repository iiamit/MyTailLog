import type { createClient } from "@/lib/supabase/server";
import { firstPageGuide } from "./firstPageGuide";

/** Bounded existence queries: setup does not need to download a whole logbook. */
export async function loadFirstPageGuide(supabase: Awaited<ReturnType<typeof createClient>>, aircraftId: string, modern = true) {
  const entries = () => supabase.from("log_entry").select("id,page_id").eq("aircraft_id", aircraftId)
    .not("page_id", "is", null).is("replaced_by_entry_id", null).is("authored_superseded_by", null);
  const [confirmed, awaitingReview, unread] = await Promise.all([
    entries().in("trust", ["confirmed", "signed"]).order("created_at").limit(1).maybeSingle(),
    entries().eq("trust", "ai_read").order("created_at").limit(1).maybeSingle(),
    supabase.from("page").select("id,logbook_id,extraction_status").eq("aircraft_id", aircraftId)
      .neq("extraction_status", "extracted").is("duplicate_of_page_id", null).order("created_at").limit(1).maybeSingle(),
  ]);
  for (const result of [confirmed, awaitingReview, unread]) if (result.error) throw new Error(result.error.message);
  return firstPageGuide(aircraftId, { confirmed: confirmed.data, awaitingReview: awaitingReview.data, unread: unread.data }, modern);
}
