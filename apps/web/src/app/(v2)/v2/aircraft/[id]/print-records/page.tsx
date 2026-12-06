import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { logbookLabel } from "@/lib/logbooks";
import { FormattedEntry } from "@/components/FormattedEntry";
import { Board, BoardHead, Leaf, Leaves } from "@/ui/Board";
import { PrintButton } from "../documents/PrintButton";

export const metadata = { title: "Every logbook entry" };

/** The printable entry report stays available after the earlier shell is retired. */
export default async function EntriesReport({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await createClient();
  const [{ data: aircraft }, { data: books }, { data: entries, error }] = await Promise.all([
    db.from("aircraft").select("tail_number").eq("id", id).single(),
    db.from("logbook").select("id, type, title").eq("aircraft_id", id),
    db.from("log_entry").select("id, entry_date, logbook_id, hobbs, tach, description, work_performed, signature_name").eq("aircraft_id", id).order("entry_date", { ascending: true, nullsFirst: true }).order("created_at"),
  ]);
  if (!aircraft) notFound();
  if (error) throw new Error("The entry report could not be loaded. Please try again.");
  const labels = new Map((books ?? []).map((b) => [b.id, logbookLabel(b.type, b.title)]));
  return <Board section="books">
    <BoardHead title="Every logbook entry" spine={false} actions={<PrintButton />} />
    <Leaves split="1fr"><Leaf label="Printable entries">
      <h2 className="text-heading">{aircraft.tail_number} — records export</h2>
      <p className="my-3 text-small text-ink-3">An index of the physical logbooks, not the legal maintenance record or an airworthiness determination. Verify against the originals.</p>
      {(entries ?? []).map((entry) => <article key={entry.id} className="break-inside-avoid border-t border-rule py-4">
        <h3 className="text-body font-semibold">{entry.entry_date ?? "Date not recorded"} · {labels.get(entry.logbook_id ?? "") ?? "Logbook"}</h3>
        <p className="text-small text-ink-3">{[entry.tach != null ? `Tach ${entry.tach}` : null, entry.hobbs != null ? `Hobbs ${entry.hobbs}` : null].filter(Boolean).join(" · ")}</p>
        <FormattedEntry text={[entry.description, entry.work_performed].filter(Boolean).join("\n")} />
        {entry.signature_name && <p className="mt-2 text-small text-ink-2">{entry.signature_name}</p>}
      </article>)}
      {!entries?.length && <p className="text-body">No entries yet.</p>}
    </Leaf></Leaves>
  </Board>;
}
