import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getAircraftShellContext } from "@/lib/aircraftContext";
import { aircraftTail } from "@/lib/v2/landing";
import { loadBooks } from "@/lib/v2/booksLoad";
import { entryTitle } from "@/lib/v2/books";
import { itemSummary } from "@/lib/v2/status";
import type { StopInfo } from "@/ui/RouteMap";
import { Board, BoardHead, Spine } from "@/ui/Board";
import { AskDesk, type AskMap } from "./AskDesk";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: `Ask the logbook · ${await aircraftTail(id)}` };
}

export default async function AskPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string }>;
}) {
  const { id } = await params;
  const { q } = await searchParams;
  const db = await createClient();
  const context = await getAircraftShellContext(db, id);
  if (!context) notFound();
  // The map of matches (W-ASK-01) is drawn from the same model as the Logbooks map; without it Ask still works.
  const books = await loadBooks(id).catch(() => null);
  let map: AskMap | null = null;
  if (books?.model && books.due && books.model.lines.length > 0) {
    const input = books.due.loaded.input;
    const entryById = new Map((input.log_entry ?? []).map((e) => [e.id, e]));
    const pageSeq = new Map((input.page ?? []).map((pg) => [pg.id, pg.page_sequence]));
    const stopInfo: Record<string, StopInfo> = {};
    for (const s of books.model.stops) {
      const first = s.entryIds.map((eid) => entryById.get(eid)).find(Boolean);
      stopInfo[s.id] = { title: s.label ?? (first ? entryTitle(first) : null), page: s.pageIds[0] ? pageSeq.get(s.pageIds[0]) ?? null : null };
    }
    map = { model: books.model, stopInfo, ringNames: Object.fromEntries(books.due.snap.items.map((i) => [i.key, itemSummary(i)])) };
  }
  return (
    <Board section="books">
      <BoardHead title="Search or ask" />
      <Spine tail={context.reg} context="confirmed entries" href={`/aircraft/${id}/logbooks/map`} />
      <AskDesk aircraftId={id} tail={context.reg} initialQuestion={q ?? ""} map={map} />
    </Board>
  );
}
