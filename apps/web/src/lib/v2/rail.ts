import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import type { AircraftShellContext } from "@/lib/aircraftContext";
import { dueSnapshot } from "@/lib/due/load";

/** Counts behind the six SectionTabs (03 §13). Confirmed data only; a failed count drops its line, never the tab. */
export type RailCounts = {
  overdue: number | null;
  dueSoon: number | null;
  pages: number | null;
  booksWithPages: number | null;
  confirmedEntries: number | null;
  toReview: number;
  trackedItems: number | null;
  openSquawks: number | null;
  toAnswer: number;
  documents: number | null;
  liveLinks: number | null;
  people: number | null;
};

export type RailTab = {
  section: "status" | "books" | "maint" | "aircraft" | "docs" | "share";
  label: string;
  href: string;
  lines: string[];
  flag?: string;
  /** The number behind `flag`, for the tablet IconRail's count badge (03 §15). */
  flagCount?: number;
  /** √n share of the free rail height (02 §3.4). */
  weight: number;
};

/**
 * GET /api/aircraft/{id}/rail (03 §13): the counts behind the SectionTabs that StatusSnapshot.counts does not carry.
 * Confirmed data only; a count that fails to load is null and drops its line, never the tab. Owner-only counts
 * (live links, people) and the editors' to-do counts are null or 0 for callers who would not see them.
 */
export type RailSectionCounts = {
  pages: number | null;
  booksWithPages: number | null;
  confirmedEntries: number | null;
  /** Maintenance items plus ADs with status open, complied or previously complied. */
  trackedItems: number | null;
  /** ADs with status open, complied or previously complied. */
  appliedAds: number | null;
  /** Equipment proposals waiting for an answer (0 for viewers). */
  equipment: number;
  /** Pages holding at least one unconfirmed entry: the Logbooks review flag (0 for viewers). */
  suggestionsWaiting: number;
  documents: number | null;
  liveLinks: number | null;
  people: number | null;
};

export async function loadRailSectionCounts(
  supabase: SupabaseClient<Database>,
  id: string,
  role: { isOwner: boolean; canEdit: boolean },
): Promise<RailSectionCounts> {
  const count = (q: PromiseLike<{ count: number | null; error: unknown }>) =>
    Promise.resolve(q).then((r) => (r.error ? null : (r.count ?? 0)));
  // Supabase caps a select at 1000 rows, so the two row reads page through in id order (long histories pass 1000).
  type Paged<T> = { data: T[] | null; error: unknown };
  const allRows = async <T,>(
    query: () => { order: (c: string) => { range: (a: number, b: number) => PromiseLike<{ data: unknown; error: unknown }> } },
  ): Promise<Paged<T>> => {
    const out: T[] = [];
    for (let start = 0; ; start += 1000) {
      const { data, error } = await query().order("id").range(start, start + 999);
      if (error) return { data: null, error };
      const got = (data ?? []) as T[];
      out.push(...got);
      if (got.length < 1000) return { data: out, error: null };
    }
  };
  const nowIso = new Date().toISOString();
  const [pageRows, confirmedEntries, items, ads, documents, liveLinks, people, proposals, unconfirmed] = await Promise.all([
    allRows<{ logbook_id: string }>(() => supabase.from("page").select("logbook_id").eq("aircraft_id", id)),
    count(supabase.from("log_entry").select("id", { count: "exact", head: true }).eq("aircraft_id", id).eq("owner_confirmed", true)),
    count(supabase.from("maintenance_item").select("id", { count: "exact", head: true }).eq("aircraft_id", id)),
    count(
      supabase
        .from("ad_compliance")
        .select("id", { count: "exact", head: true })
        .eq("aircraft_id", id)
        .in("status", ["open", "complied", "previously_complied"]),
    ),
    count(supabase.from("document").select("id", { count: "exact", head: true }).eq("aircraft_id", id)),
    role.isOwner
      ? count(
          supabase
            .from("record_room")
            .select("id", { count: "exact", head: true })
            .eq("aircraft_id", id)
            .is("revoked_at", null)
            .gt("expires_at", nowIso),
        )
      : Promise.resolve(null),
    role.isOwner
      ? count(supabase.from("aircraft_share").select("id", { count: "exact", head: true }).eq("aircraft_id", id))
      : Promise.resolve(null),
    role.canEdit
      ? count(supabase.from("equipment_proposal").select("id", { count: "exact", head: true }).eq("aircraft_id", id))
      : Promise.resolve(0),
    role.canEdit
      ? allRows<{ page_id: string | null }>(() => supabase.from("log_entry").select("page_id").eq("aircraft_id", id).eq("owner_confirmed", false))
      : Promise.resolve(null),
  ]);
  const pages = pageRows.error ? null : (pageRows.data ?? []);
  const review = unconfirmed && !unconfirmed.error ? new Set((unconfirmed.data ?? []).map((e) => e.page_id).filter(Boolean)).size : 0;
  return {
    pages: pages ? pages.length : null,
    booksWithPages: pages ? new Set(pages.map((p) => p.logbook_id)).size : null,
    confirmedEntries,
    trackedItems: items == null || ads == null ? null : items + ads,
    appliedAds: ads,
    equipment: proposals ?? 0,
    suggestionsWaiting: review,
    documents,
    liveLinks,
    people,
  };
}

/** The layout's rail: the shell context already holds the badges, so only the section counts and the engine run. */
export async function loadRailCounts(
  supabase: SupabaseClient<Database>,
  ctx: AircraftShellContext,
  userId: string | null,
): Promise<RailCounts> {
  const id = ctx.id;
  const [section, openSquawks] = await Promise.all([
    // The badges come from the shell context, so the section loader skips its own to-do queries.
    loadRailSectionCounts(supabase, id, { isOwner: ctx.isOwner, canEdit: false }),
    supabase
      .from("squawk")
      .select("id", { count: "exact", head: true })
      .eq("aircraft_id", id)
      .eq("status", "open")
      .then((r) => (r.error ? null : (r.count ?? 0))),
  ]);
  // Same engine run as the Status board, so the rail never disagrees with the verdict; unknown on failure.
  const due = userId ? await dueSnapshot(id, userId).catch(() => null) : null;
  return {
    overdue: due?.snap.counts.overdue ?? null,
    dueSoon: due?.snap.counts.dueSoon ?? null,
    pages: section.pages,
    booksWithPages: section.booksWithPages,
    confirmedEntries: section.confirmedEntries,
    toReview: ctx.canEdit ? ctx.badges.review : 0,
    trackedItems: section.trackedItems,
    openSquawks,
    toAnswer: ctx.canEdit ? ctx.badges.equipment : 0,
    documents: section.documents,
    liveLinks: section.liveLinks,
    people: section.people,
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Tab text per 03 §13. */
export function railTabs(aircraftId: string, c: RailCounts, isOwner: boolean): RailTab[] {
  const a = `/aircraft/${aircraftId}`;
  const statusLine =
    c.overdue == null || c.dueSoon == null
      ? []
      : c.overdue > 0
        ? [`${c.overdue} overdue, ${c.dueSoon} soon`]
        : c.dueSoon > 0
          ? [`${c.dueSoon} due soon`]
          : c.trackedItems
            ? ["Nothing tracked is overdue"]
            : ["Nothing tracked yet"];
  const books =
    c.pages == null
      ? []
      : c.pages === 0
        ? ["No pages yet", "Add the first book"]
        : [
            `${plural(c.pages, "page")} in ${plural(c.booksWithPages ?? 0, "book")}`,
            ...(c.confirmedEntries == null ? [] : [plural(c.confirmedEntries, "entry", "entries")]),
          ];
  const maint = [
    ...(c.trackedItems == null ? [] : [c.trackedItems === 0 ? "Nothing tracked yet" : plural(c.trackedItems, "tracked item")]),
    ...(c.openSquawks == null ? [] : [c.openSquawks === 0 ? "No open squawks" : plural(c.openSquawks, "open squawk")]),
  ];
  const share = isOwner
    ? c.liveLinks == null
      ? []
      : [c.liveLinks === 0 ? "No links live" : `${plural(c.liveLinks, "link")} live`]
    : ["Dossier and summary"];
  return [
    { section: "status", label: "Status", href: `${a}/status`, lines: statusLine, weight: Math.sqrt(c.trackedItems ?? 0) },
    {
      section: "books",
      label: "Logbooks",
      href: `${a}/logbooks`,
      lines: books,
      flag: c.toReview > 0 ? `${c.toReview} to review` : undefined,
      flagCount: c.toReview > 0 ? c.toReview : undefined,
      weight: Math.sqrt(c.pages ?? 0),
    },
    {
      section: "maint",
      label: "Maintenance",
      href: `${a}/maintenance`,
      lines: maint,
      weight: Math.sqrt((c.trackedItems ?? 0) + (c.openSquawks ?? 0)),
    },
    {
      section: "aircraft",
      label: "Aircraft",
      href: `${a}/hours`,
      lines: ["Hours, equipment, W&B", ...(c.toAnswer > 0 ? [`${c.toAnswer} to answer`] : [])],
      weight: Math.sqrt(c.toAnswer + 1),
    },
    {
      section: "docs",
      label: "Documents",
      href: `${a}/documents`,
      lines: c.documents == null ? [] : [c.documents === 0 ? "Nothing filed yet" : `${c.documents} in the vault`],
      weight: Math.sqrt(c.documents ?? 0),
    },
    {
      section: "share",
      label: "Share",
      href: `${a}/share`,
      lines: share,
      weight: Math.sqrt((c.liveLinks ?? 0) + (c.people ?? 0)),
    },
  ];
}
