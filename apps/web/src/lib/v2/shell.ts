import { sectionFor, type Section } from "@/lib/uiV2";
import type { RailTab } from "@/lib/v2/rail";

/**
 * The web shell's responsive bands (03 §15). Viewport widths, not container widths: they take precedence over 02 §3.11
 * for the shell. Tailwind's `md` (768) and the `max-[1279px]` variants in Board and SourceMat use the same numbers.
 */
export const PHONE_MAX = 767;
export const DRAWER_MAX = 1279;

export type Band = "phone" | "drawer" | "desktop";

/** The section a browser path belongs to (with or without the internal /v2 prefix), for boards drawn without a page. */
export function sectionOfPath(pathname: string | null): Section | null {
  const m = /^(?:\/v2)?\/aircraft\/[^/]+\/([^/?#]+)/.exec(pathname ?? "");
  return sectionFor(m?.[1]);
}

/** phone below 768 (pushed page view), drawer from 768 to 1279 (SourceMat as a Drawer), desktop from 1280 (inline mat). */
export function bandFor(width: number): Band {
  if (width <= PHONE_MAX) return "phone";
  if (width <= DRAWER_MAX) return "drawer";
  return "desktop";
}

// --- Source drawer state (03 §15: per browser in localStorage, try/catch, default closed) ----------------------------

export const SOURCE_DRAWER_KEY = "mtl_source_drawer";

type Store = Pick<Storage, "getItem" | "setItem">;

export function readDrawerOpen(storage: Store | null | undefined): boolean {
  try {
    return storage?.getItem(SOURCE_DRAWER_KEY) === "open";
  } catch {
    return false;
  }
}

/** Returns false when the choice could not be stored (private mode, blocked storage); the page keeps it in memory. */
export function writeDrawerOpen(storage: Store | null | undefined, open: boolean): boolean {
  try {
    if (!storage) return false;
    storage.setItem(SOURCE_DRAWER_KEY, open ? "open" : "closed");
    return true;
  } catch {
    return false;
  }
}

/**
 * What "open the page" does in each band: the desktop mat is always on screen, the drawer band opens (and remembers)
 * the Drawer, the phone pushes a full-screen page view that is never remembered.
 */
export function openSourceState(band: Band, state: { drawer: boolean; page: boolean }): { drawer: boolean; page: boolean } {
  if (band === "drawer") return { drawer: true, page: false };
  if (band === "phone") return { drawer: state.drawer, page: true };
  return state;
}

/**
 * The Drawer's top edge: just below the lowest of the board head and spine (03 §15 "full height below the spine"), but
 * never so low that less than 240px of page is left, and never above the viewport.
 */
export function drawerTop(edges: number[], viewportHeight: number): number {
  const lowest = edges.reduce((max, y) => (Number.isFinite(y) && y > max ? y : max), 0);
  return Math.round(Math.max(0, Math.min(lowest, viewportHeight - 240)));
}

/**
 * Whether Escape closes the source Drawer or page view. The Drawer is not modal, so Escape is only its own when nothing
 * else claims it: never while another modal is open (a confirm dialog must get its own close request), never when a
 * handler already took it, and never from a field or control elsewhere on the board. It does close the pushed phone
 * view (it is the modal), and the Drawer when focus is inside it, on what opened it, or on the page itself.
 */
export function escapeClosesSource(e: {
  defaultPrevented: boolean;
  otherModalOpen: boolean;
  pushed: boolean;
  inMat: boolean;
  onOpener: boolean;
  onPage: boolean;
}): boolean {
  if (e.defaultPrevented || e.otherModalOpen) return false;
  return e.pushed || e.inMat || e.onOpener || e.onPage;
}

// --- Phone tab bar (02 §9.4)-------------------------------------------------------------------------------------

export type PhoneTab = {
  section: Exclude<RailTab["section"], "docs">;
  label: string;
  href: string;
  current: boolean;
  /** The Logbooks review count, mirrored from the rail flag. */
  badge?: number;
  /** "Logbooks, tab 2 of 5, 6 pages to review". */
  name: string;
};

const PHONE_LABEL: Record<PhoneTab["section"], string> = {
  status: "Status",
  books: "Logbooks",
  maint: "Maint.",
  aircraft: "Aircraft",
  share: "Share",
};

/** Five tabs: Status, Logbooks, Maint., Aircraft, Share. Documents live under Aircraft, so Documents opens that tab. */
export function phoneTabs(tabs: RailTab[], open: Section | null): PhoneTab[] {
  const current = open === "docs" ? "aircraft" : open === "setup" ? "status" : open;
  const five = tabs.filter((t): t is RailTab & { section: PhoneTab["section"] } => t.section !== "docs");
  return five.map((t, i) => {
    const badge = t.flag ? Number.parseInt(t.flag, 10) || undefined : undefined;
    const label = PHONE_LABEL[t.section];
    // The visible word starts the name (WCAG 2.5.3 Label in Name: "Maint." is what a voice-control user says).
    const spoken = t.section === "maint" ? `${label} (Maintenance)` : label;
    return {
      section: t.section,
      label,
      href: t.href,
      current: t.section === current,
      badge,
      name: [`${spoken}, tab ${i + 1} of ${five.length}`, badge ? `${badge} ${badge === 1 ? "page" : "pages"} to review` : null]
        .filter(Boolean)
        .join(", "),
    };
  });
}
