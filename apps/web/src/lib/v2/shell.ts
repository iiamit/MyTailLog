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

// --- Phone tab bar (02 §9.4) -------------------------------------------------------------------------------------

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
    const spoken = t.section === "maint" ? "Maintenance" : label;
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
