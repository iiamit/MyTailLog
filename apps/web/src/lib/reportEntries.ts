import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";

type Entry = Pick<Database["public"]["Tables"]["log_entry"]["Row"], "id" | "entry_date" | "logbook_id" | "hobbs" | "tach" | "description" | "work_performed" | "signature_name">;

/** Stay below the hosted row cap and fail visibly rather than printing a partial report. */
export async function reportEntries(db: SupabaseClient<Database>, aircraftId: string): Promise<Entry[]> {
  const entries: Entry[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db.from("log_entry")
      .select("id, entry_date, logbook_id, hobbs, tach, description, work_performed, signature_name")
      .eq("aircraft_id", aircraftId)
      .order("entry_date", { ascending: true, nullsFirst: true }).order("created_at").order("id")
      .range(offset, offset + 499);
    if (error || !data) throw new Error("The complete records report could not be loaded. Please try again.");
    entries.push(...data);
    if (data.length < 500) return entries;
  }
}
