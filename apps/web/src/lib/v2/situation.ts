// W-STATUS-02 situations and the board-head More menu (14 D4, 04 W-STATUS-01 Interactions). Pure, so the node tests
// pin which overrides the owner is offered and which panel each situation draws.

import type { Situation } from "@/lib/due/engine";

export type Override = "in_shop" | "preparing_sale" | null;
export type MenuItem = { label: string; value: Override };

/**
 * What the owner's More menu offers (D4): with no override, "It's in the shop" and "I'm selling {tail}"; with one
 * set, the way back ("Not in the shop any more" / "Not selling any more") and the other override. A visit marked in
 * the shop or a live buyer room also sets a situation, but only the visit or the room clears those, so the menu
 * never offers to clear what it did not set. Nothing during setup: there is no Status to change yet.
 */
export function situationMenu(override: Override, situation: Situation, tail: string): MenuItem[] {
  if (situation === "setup") return [];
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
