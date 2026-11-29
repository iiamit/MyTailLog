/**
 * URL state rules of 03 §11 shared by the binder's keys and links.
 *
 * - Transient panels (`?panel=`, and the right-leaf forms opened as `edit`, `record` or `report`) push, so Back
 *   closes them; Esc drops them.
 * - Selections (`stop`, `visit`, `gap`, `row`, …) replace on the same screen; once no panel is open, Esc clears them.
 * - Filters and view parameters (`book`, `from`, `to`, `q`, `date`, `rate`, …) are never touched by Esc.
 */

export const PANEL_PARAMS = ["panel", "edit", "record", "report"] as const;
export const SELECTION_PARAMS = [
  "stop", "visit", "gap", "row", "page", "sample", "part", "revision", "document", "doc", "room", "finding", "ad", "squawk",
] as const;

/** Screens whose query is focus, not selection (the review desk's `entry`/`field`): Esc leaves them alone. */
const ESC_EXEMPT = /^\/aircraft\/[^/]+\/logbooks\/review\/[^/]+$/;

/**
 * Where Esc goes from this URL: the same path without its panel, else without its selection; null when there is
 * nothing to drop. `pathname` is the public path (no /v2 prefix).
 */
export function escapeTarget(pathname: string, search: URLSearchParams): string | null {
  if (ESC_EXEMPT.test(pathname)) return null;
  const next = new URLSearchParams(search);
  const drop = (keys: readonly string[]) => keys.filter((k) => next.has(k)).forEach((k) => next.delete(k));
  if (PANEL_PARAMS.some((k) => next.has(k))) drop(PANEL_PARAMS);
  else if (SELECTION_PARAMS.some((k) => next.has(k))) drop(SELECTION_PARAMS);
  else return null;
  const qs = next.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

/** 03 §11.1: opening a panel is a push (Back closes it); changing a selection or a filter on the same screen replaces. */
export function historyModeFor(change: "panel" | "selection" | "filter"): "push" | "replace" {
  return change === "panel" ? "push" : "replace";
}
