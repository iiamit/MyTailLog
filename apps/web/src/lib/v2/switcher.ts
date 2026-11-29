/**
 * W-SWITCH-01 Aircraft switcher (03 §6): switching keeps the section and its sub-tab, never the screen's subject
 * (another aircraft has no such entry, item or page), and each row names the viewer's role.
 */

const SUB_TABS: Record<string, readonly string[]> = {
  status: ["plan"],
  logbooks: ["map", "list", "pages", "add", "review"],
  maintenance: ["items", "ads", "squawks", "annual", "records-check"],
  share: ["dossier", "summary"],
};
const SECTION_SCREENS = new Set([
  "status", "logbooks", "maintenance", "share", "ask", "hours", "oil", "equipment", "weight-balance", "details",
  "documents", "inbox", "costs", "engine-history",
]);

/**
 * The path under `/aircraft/{id}/` the switcher opens for the screen now showing. `segments` are the route
 * segments below the aircraft (useSelectedLayoutSegments in the aircraft layout).
 */
export function switchPath(segments: readonly string[]): string {
  const [first, second] = segments;
  if (!first || !SECTION_SCREENS.has(first)) return "status";
  if (second && SUB_TABS[first]?.includes(second)) return `${first}/${second}`;
  return first;
}

export type ShelfRole = "owner" | "editor" | "viewer";
export const ROLE_LINE: Record<ShelfRole, string> = {
  owner: "you are the owner",
  editor: "you can add and confirm entries",
  viewer: "you can view",
};
