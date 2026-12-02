import type { Room } from "@/lib/recordRoom";
import { BOOK_NAME, counts, type MapModel } from "@/lib/mapModel";
import { fmtDate } from "@/lib/due/engine";
import { buildDossier, buildSummary, roomMap, type DossierModel, type ShareInput, type SummaryModel } from "@/lib/share/model";

// ===========================================================================
// What a record room shows (W-SHARE-02), as pure functions of the room and the share input, so every owner choice
// is testable (SEC-06, test/record-room-view.test.ts). The recipient sees only what the owner selected:
//  - logbook_ids scopes the map, the Overhauls block and the pre-buy dossier (not just the Logbooks tab);
//  - include_gaps_note decides the "Missing" section and whether the owner's gap explanations travel at all;
//  - include_summary, include_squawks and include_reporters shape the summary and the rings on the map;
//  - include_dossier gates the Overhauls block and the dossier; include_scans gates every page link.
// ===========================================================================

export type RoomFlags = Pick<
  Room,
  "logbook_ids" | "map_window" | "include_summary" | "include_scans" | "include_dossier" | "include_squawks"
  | "include_reporters" | "include_gaps_note" | "label"
> & { document_ids?: string[] };

/** Gap statuses that carry the owner's explanation; without the gaps note they read as a plain open gap. */
const EXPLAINED = new Set(["asked_previous_owner", "no_pages_exist"]);

/**
 * The share input cut down to what this room may show. Entries, pages, books and gaps of unselected logbooks are
 * dropped; an AD keeps its compliance status but not a proof entry from an unselected book. Without the gaps note,
 * the owner's explanation of each gap (status and note) is removed, so it can't reach the map or the dossier.
 *
 * The aircraft's meters are aircraft-level, not logbook content: the tach, hobbs and airframe readings of a dropped
 * entry are kept as bare readings (no text, page or signer), so the dossier's header and "hours since overhaul"
 * read the same current hours as the aircraft-wide Summary instead of the last reading in a shared book.
 */
export function scopeShareToRoom(s: ShareInput, room: Pick<RoomFlags, "logbook_ids" | "include_gaps_note" | "document_ids">): ShareInput {
  const books = new Set(room.logbook_ids);
  const entries = s.input.log_entry ?? [];
  const kept = new Set(entries.filter((e) => books.has(e.logbook_id)).map((e) => e.id));
  // A confirmed proof entry outside the room: keep the AD row, drop the citation. An unconfirmed one stays
  // referenced, so the AD still reads "Proof not yet confirmed".
  const hiddenProof = new Set(entries.filter((e) => !kept.has(e.id) && counts(e)).map((e) => e.id));
  const gaps = (s.input.logbook_gap ?? []).filter((g) => books.has(g.logbook_id));
  const meterOnly = entries
    .filter((e) => !kept.has(e.id) && counts(e) && (e.tach != null || e.hobbs != null || e.airframe != null))
    .map((e, i) => ({ id: `room-meter-${i}`, reading_date: e.entry_date, tach: e.tach ?? null, hobbs: e.hobbs ?? null, airframe: e.airframe ?? null, source: "manual" }));
  return {
    ...s,
    input: {
      ...s.input,
      logbook: (s.input.logbook ?? []).filter((b) => books.has(b.id)),
      log_entry: entries.filter((e) => kept.has(e.id)),
      page: (s.input.page ?? []).filter((p) => books.has(p.logbook_id)),
      hours_reading: [...(s.input.hours_reading ?? []), ...meterOnly],
      logbook_gap: room.include_gaps_note
        ? gaps
        : gaps.map((g) => ({ ...g, note: null, status: EXPLAINED.has(g.status) ? "open" : g.status })),
    },
    extras: {
      ...s.extras,
      documentEvents: (s.extras.documentEvents ?? []).filter((event) => event.source_document_ids.length > 0 && event.source_document_ids.every((id) => room.document_ids?.includes(id))),
      ads: s.extras.ads.map((a) => (a.reference_entry_id && hiddenProof.has(a.reference_entry_id) ? { ...a, reference_entry_id: null } : a)),
    },
  };
}

/** The room's summary (W-SHARE-04): only with include_summary; squawks and their reporters only when chosen. */
export function roomSummary(s: ShareInput, room: Pick<RoomFlags, "include_summary" | "include_squawks" | "include_reporters">): SummaryModel | null {
  if (!room.include_summary) return null;
  return buildSummary(s, { includeSquawks: room.include_squawks, includeReporters: room.include_squawks && room.include_reporters });
}

/** The pre-buy dossier as the room shares it (/r/{token}/dossier and the Overhauls block): only the room's books. */
export function roomDossier(s: ShareInput, room: RoomFlags): DossierModel | null {
  if (!room.include_dossier) return null;
  return buildDossier(scopeShareToRoom(s, room), { preparedFor: room.label });
}

export type RoomMapView = {
  model: MapModel;
  /** The "Missing" section's lines, or null when the owner left the gaps note out (the section is not shown). */
  missing: string[] | null;
  overhauls: { engine: string; prop: string } | null;
  /** Whether entries link to their page scans. */
  scanLinks: boolean;
};

const overhaulLine = (o: DossierModel["engine"] | DossierModel["prop"]) =>
  `${o.lastOverhaul ?? "none in the confirmed entries"}${o.since ? `. ${o.since}` : ""}.`;

/** The map tab: the room's books only, rings only with the summary, the Missing and Overhauls blocks per the flags. */
export function roomMapView(s: ShareInput, room: RoomFlags): RoomMapView {
  const scoped = scopeShareToRoom(s, room);
  // The line-ahead window ends at the aircraft's annual (+14 days), even when the annual is signed in a book this
  // room leaves out; only the window's end date comes from the whole aircraft, never an entry.
  const full = roomMap(scoped, room, s);
  // Rings are what is due; the room shows them only with the summary. Planned visits are the owner's own.
  const model = { ...full, rings: room.include_summary ? full.rings : [], visits: [] };
  const missing = room.include_gaps_note
    ? model.gaps.map((g) => {
      const why = g.status === "asked_previous_owner" ? " The owner has asked the previous owner for them." : g.status === "no_pages_exist" ? " The owner says no pages exist for this time." : "";
      return `${BOOK_NAME[g.logbook]} logbook: no pages from ${fmtDate(g.from)} to ${fmtDate(g.to)}.${why}`;
    })
    : null;
  const dossier = roomDossier(s, room);
  return {
    model,
    missing,
    overhauls: dossier && { engine: overhaulLine(dossier.engine), prop: overhaulLine(dossier.prop) },
    scanLinks: room.include_scans,
  };
}

/**
 * The record room's document title (03 §16): "{tail}, records shared by {owner name}". An owner with no name on the
 * profile reads as "records shared by the owner"; an inactive link gets the generic title so it leaks nothing.
 */
export function roomDocumentTitle(tail: string | null | undefined, ownerName: string | null | undefined): string {
  const t = tail?.trim();
  if (!t) return "Shared aircraft records · MyTailLog";
  return `${t}, records shared by ${ownerName?.trim() || "the owner"}`;
}
