import type { DueItem, MeterView, Situation } from "@/lib/due/engine";
import { LOGBOOK_LABEL, LOGBOOK_TYPES } from "@/lib/logbooks";

/**
 * W-SETUP-02 (04 §W-SETUP-02, 03 §11.3): `/status` uses the "new aircraft, nothing scanned" layout while the
 * aircraft is not status-ready (situation `setup`), and also when it is status-ready (`attention` / `all_clear`)
 * but no logbook entry is confirmed yet beyond the annual the owner confirmed in setup. The other situations
 * (in the shop, preparing a sale, annual month) keep their own anatomy.
 */
export function usesSetupLayout(
  situation: Situation,
  items: Pick<DueItem, "kind" | "source" | "lastDone">[],
  entries: { id: string; trust?: string | null; replaced_by_entry_id?: string | null }[],
): boolean {
  if (situation === "setup") return true;
  if (situation !== "attention" && situation !== "all_clear") return false;
  const annualEntry = items.find((i) => i.kind === "annual" && i.source === "maintenance")?.lastDone?.entryId ?? null;
  return !entries.some((e) => e.trust !== "ai_read" && !e.replaced_by_entry_id && e.id !== annualEntry);
}

/** "Pages in": one line per standard book, in binder order. */
export function pagesIn(books: { id: string; type: string }[], pages: { logbook_id: string }[]): { type: string; label: string; pages: number }[] {
  const byBook = new Map<string, number>();
  for (const p of pages) byBook.set(p.logbook_id, (byBook.get(p.logbook_id) ?? 0) + 1);
  return LOGBOOK_TYPES.filter((t) => books.some((b) => b.type === t)).map((type) => ({
    type,
    label: LOGBOOK_LABEL[type],
    pages: books.filter((b) => b.type === type).reduce((n, b) => n + (byBook.get(b.id) ?? 0), 0),
  }));
}

const SOURCE: Partial<Record<NonNullable<MeterView["source"]>, string>> = {
  manual: "you",
  tach_photo: "you, from a photo",
  myflightbook: "MyFlightBook",
  api: "a connected app",
  entry: "a confirmed logbook entry",
  starting: "enrollment",
};

/** "What we know" with where each value came from. Nothing is guessed: unknown values say so. */
export function whatWeKnow(
  meters: { tach: MeterView; hobbs: MeterView },
  annual: Pick<DueItem, "lastDone"> | null,
  fmt: (iso: string) => string,
): { label: string; value: string; source: string }[] {
  const shown = (["tach", "hobbs"] as const).filter((m) => meters[m].source && meters[m].face != null);
  const m = shown[0] ? meters[shown[0]] : null;
  const last = annual?.lastDone;
  return [
    {
      label: "Meters",
      value: shown.length ? shown.map((k, i) => `${i ? k : k[0].toUpperCase() + k.slice(1)} ${meters[k].face!.toFixed(1)}`).join(", ") : "Not recorded yet",
      source: m ? `${SOURCE[m.source!] ?? m.source}${m.asOf ? `, ${fmt(m.asOf)}` : ""}` : "",
    },
    {
      label: "Last annual",
      value: last?.date ? `${fmt(last.date)}${last.hours != null ? ` at ${last.hours.toFixed(1)}` : ""}` : "Not given yet",
      source: !last?.date ? "" : last.entryId ? `confirmed by you${last.pageLabel ? `, ${last.pageLabel}` : ""}` : "you, until its page is scanned",
    },
  ];
}

/**
 * W-SETUP-01 "each answer can be changed after it is saved": setup may move an item's last-done date earlier only
 * to correct the owner's own typed answer. A date backed by a confirmed logbook entry, or by recorded completions,
 * is corrected at that record instead (the item page), never overwritten from setup.
 */
export function typedAnswerMayMoveBack(lastDone: Pick<DueItem, "lastDone">["lastDone"], completionRows: number): boolean {
  return completionRows === 0 && !lastDone?.entryId;
}
