// W-STATUS-02 situations and the board-head More menu (14 D4, 04 W-STATUS-01 Interactions). Pure, so the node tests
// pin which overrides the owner is offered and which panel each situation draws.

import type { DueItem, Situation, VisitView } from "@/lib/due/engine";

export type Override = "in_shop" | "preparing_sale" | null;
export type MenuItem = { label: string; value: Override };

/**
 * What the owner's More menu offers (D4): with no override, "It's in the shop" and "I'm selling {tail}"; with one
 * set, the way back ("Not in the shop any more" / "Not selling any more") and the other override. A visit marked in
 * the shop or a live buyer room also sets a situation, but only the visit or the room clears those, so the menu
 * never offers to clear what it did not set. Nothing during setup: there is no Status to change yet. Nothing for
 * editors and viewers: only the owner sets a situation (D4), and setSituation refuses anyone else on the server.
 */
export function situationMenu(override: Override, situation: Situation, tail: string, { isOwner }: { isOwner: boolean }): MenuItem[] {
  if (!isOwner || situation === "setup") return [];
  const shop: MenuItem = { label: "It's in the shop", value: "in_shop" };
  const sale: MenuItem = { label: `I'm selling ${tail}`, value: "preparing_sale" };
  if (override === "in_shop") return [{ label: "Not in the shop any more", value: null }, sale];
  if (override === "preparing_sale") return [{ label: "Not selling any more", value: null }, shop];
  // Set by a visit in the shop or a live buyer room: offer only the other override.
  if (situation === "in_shop") return [sale];
  if (situation === "preparing_sale") return [shop];
  return [shop, sale];
}

export type PanelKind = "in_shop" | "preparing_sale" | "annual_month" | "all_clear" | null;

/** The right leaf a situation draws when no visit is open (W-STATUS-02); attention keeps the selected row's page. */
export function situationPanel(situation: Situation): PanelKind {
  return situation === "in_shop" || situation === "preparing_sale" || situation === "annual_month" || situation === "all_clear" ? situation : null;
}

export function parseOverride(v: unknown): Override | undefined {
  return v === "in_shop" || v === "preparing_sale" ? v : v === "" || v === "none" ? null : undefined;
}

/**
 * Whether a situation panel may offer the owner its clear control: only when the owner's override is the thing that
 * caused the situation. An in_shop visit outranks a sale override in the engine, so the in-shop panel must not post
 * "none" and silently drop "I'm selling".
 */
export function panelClears(override: Override, situation: Situation): boolean {
  return override !== null && override === situation;
}

export type MovedDate = { itemKey: string; label: string; doneDate: string; nextDue: string | null; entryId: string; pageLabel: string | null };

/**
 * The all-clear panel's "What {Month}'s entries moved" (04 W-STATUS-02): only entries that changed a due date, which
 * are the entries behind an item's last completion, done within the last `days` days and not just read by the AI.
 * An oil top-off or a squawk note moves nothing and is never listed. Newest first, at most `limit`.
 */
export function entriesThatMoved(
  items: Pick<DueItem, "key" | "label" | "firstDate" | "lastDone">[],
  today: string,
  days = 30,
  limit = 6,
): MovedDate[] {
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
  return items
    .flatMap((i) => {
      const ld = i.lastDone;
      if (!ld?.entryId || !ld.date || ld.trust === "ai_read" || ld.date < since || ld.date > today) return [];
      return [{ itemKey: i.key, label: i.label, doneDate: ld.date, nextDue: i.firstDate, entryId: ld.entryId, pageLabel: ld.pageLabel }];
    })
    .sort((x, y) => (x.doneDate < y.doneDate ? 1 : x.doneDate > y.doneDate ? -1 : x.label.localeCompare(y.label)))
    .slice(0, limit);
}

/**
 * The `?visit=` value of the suggested visit the annual rides in, for annual month's "Book this visit"
 * (W-STATUS-02), or null when the engine suggested none. Planned visits are already booked.
 */
export function annualVisitParam(snap: { visits: { suggested: Pick<VisitView, "suggestionKey" | "items">[] } }, annualKey: string | undefined): string | null {
  if (!annualKey) return null;
  const v = snap.visits.suggested.find((x) => x.suggestionKey && x.items.some((i) => i.key === annualKey));
  return v ? `sugg:${v.suggestionKey}` : null;
}

export type OpenGap = { id: string; logbook_id: string; from_date: string; to_date: string; status: string };

/**
 * Logbook gaps nobody has explained yet (status open), and the longest of them: preparing a sale counts them, annual
 * month names the longest ("Your IA may ask about the gap", W-STATUS-02).
 */
export function openGaps(gaps: OpenGap[] | undefined): { count: number; longest: OpenGap | null } {
  const open = (gaps ?? []).filter((g) => g.status === "open");
  const span = (g: OpenGap) => Date.parse(g.to_date) - Date.parse(g.from_date);
  const longest = open.reduce<OpenGap | null>((best, g) => (!best || span(g) > span(best) ? g : best), null);
  return { count: open.length, longest };
}
