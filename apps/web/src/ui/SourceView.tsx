"use client";

import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { ChevronLeft, FileImage, X } from "lucide-react";
import { DRAWER_MAX, PHONE_MAX, bandFor, openSourceState, readDrawerOpen, writeDrawerOpen, type Band } from "@/lib/v2/shell";

/**
 * Where the source page lives at each width (03 §15): inline on the desktop spread, a Drawer over the left leaf from
 * 768 to 1279 (open state per browser, default closed), and a pushed full-screen page view below 768. One store for the
 * board: the mat, "Show page" in the board head and every PageCite read and change it.
 */
type State = { drawer: boolean; page: boolean };

const listeners = new Set<() => void>();
let state: State | null = null;
let opener: HTMLElement | null = null;
const SERVER: State = { drawer: false, page: false };

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function current(): State {
  state ??= { drawer: readDrawerOpen(storage()), page: false };
  return state;
}

function set(next: State) {
  const prev = current();
  if (prev.drawer !== next.drawer) writeDrawerOpen(storage(), next.drawer);
  state = next;
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useSourceView(): State {
  return useSyncExternalStore(subscribe, current, () => SERVER);
}

const bandQuery = () => [`(max-width: ${PHONE_MAX}px)`, `(max-width: ${DRAWER_MAX}px)`];
function subscribeBand(fn: () => void) {
  const lists = bandQuery().map((q) => window.matchMedia(q));
  lists.forEach((l) => l.addEventListener("change", fn));
  return () => lists.forEach((l) => l.removeEventListener("change", fn));
}

/** The current band; the server renders the desktop spread. */
export function useBand(): Band {
  return useSyncExternalStore(subscribeBand, () => bandFor(window.innerWidth), () => "desktop");
}

/** Show the source page: opens the Drawer (remembered) or pushes the page view, by band. Desktop: nothing to open. */
export function openSource(from?: HTMLElement | null) {
  const band = bandFor(window.innerWidth);
  if (band === "desktop") return;
  opener = from ?? (document.activeElement as HTMLElement | null);
  set(openSourceState(band, current()));
}

export function closeSource() {
  const s = current();
  set(s.page ? { ...s, page: false } : { ...s, drawer: false });
  const back = opener;
  opener = null;
  if (back?.isConnected) back.focus();
}

/**
 * The dark mat that holds a scanned page (02 §3.13). `pinned` keeps it inline at every width, for screens where the
 * scan is the work (the review desk, 03 §15).
 */
export function SourceMat({
  title,
  meta,
  pinned,
  children,
}: {
  title?: string;
  meta?: string;
  pinned?: boolean;
  children?: React.ReactNode;
}) {
  const { drawer, page } = useSourceView();
  const band = useBand();
  const pathname = usePathname();
  const ref = useRef<HTMLElement | null>(null);
  const bar = useRef<HTMLButtonElement | null>(null);
  const headingId = useId();
  const open = !pinned && ((band === "drawer" && drawer) || (band === "phone" && page));
  const pushed = !pinned && band === "phone" && page;

  // A new screen closes the pushed page view; the Drawer stays as the owner left it.
  const last = useRef(pathname);
  useEffect(() => {
    if (last.current !== pathname && current().page) set({ ...current(), page: false });
    last.current = pathname;
  }, [pathname]);

  // Opening moves focus to Close / Back (02 §3.15); Escape closes; the pushed view keeps Tab inside itself.
  useEffect(() => {
    if (!open) return;
    if (opener) bar.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      const inside = ref.current?.contains(e.target as Node);
      if (e.key === "Escape" && (inside || pushed || !document.querySelector('[aria-expanded="true"]:not(.show-page)'))) {
        e.preventDefault();
        closeSource();
      } else if (e.key === "Tab" && pushed && ref.current) {
        const items = [...ref.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])')];
        if (!items.length) return;
        const first = items[0];
        const lastItem = items[items.length - 1];
        if (e.shiftKey && (document.activeElement === first || !inside)) {
          e.preventDefault();
          lastItem.focus();
        } else if (!e.shiftKey && (document.activeElement === lastItem || !inside)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, pushed]);

  const screen = () => (typeof document === "undefined" ? null : document.getElementById("board-title")?.textContent?.trim()) || "the board";

  return (
    <section
      ref={ref}
      id="source-mat"
      aria-label="Source page"
      data-source-mat=""
      data-pinned={pinned ? "" : undefined}
      data-drawer={drawer ? "open" : "closed"}
      data-page={page ? "open" : "closed"}
      role={pushed ? "dialog" : undefined}
      aria-modal={pushed ? true : undefined}
      aria-labelledby={pushed && title ? headingId : undefined}
      className="source-mat flex min-w-0 flex-col gap-3 overflow-auto rounded-leaf bg-mat p-[18px] text-on-cover shadow-leaf"
    >
      {!pinned && (
        <div className="source-mat-bar -mt-1.5 -mb-1 flex items-center">
          {band === "phone" ? (
            <button
              ref={bar}
              type="button"
              onClick={closeSource}
              className="state-layer -ml-2 inline-flex min-h-11 items-center gap-0.5 rounded-control pr-3 pl-1 text-[16px] font-semibold text-on-cover"
            >
              <ChevronLeft aria-hidden size={22} /> Back to {screen()}
            </button>
          ) : (
            <button
              ref={bar}
              type="button"
              onClick={closeSource}
              aria-label="Close the page"
              className="state-layer ml-auto inline-flex size-11 items-center justify-center rounded-control text-on-cover"
            >
              <X aria-hidden size={20} />
            </button>
          )}
        </div>
      )}
      {title ? (
        <div className="text-[13px] leading-[1.45] text-on-cover-2">
          <h2 id={headingId} className="text-[15px] font-normal text-on-cover">
            {title}
          </h2>
          {meta}
        </div>
      ) : null}
      {children ?? <p className="m-auto text-[15px] text-on-cover-2">Select a row to see its page.</p>}
    </section>
  );
}

/** "Show page" at the right of the board head (03 §15), shown below 1280 on boards that carry a SourceMat. */
export function ShowPageButton() {
  const { drawer, page } = useSourceView();
  const band = useBand();
  const expanded = band === "drawer" ? drawer : band === "phone" ? page : undefined;
  return (
    <button
      type="button"
      aria-controls="source-mat"
      aria-expanded={expanded}
      onClick={(e) => (band === "drawer" && drawer ? closeSource() : openSource(e.currentTarget))}
      className="show-page state-layer h-[42px] items-center gap-2 rounded-control border border-on-board-2 px-3.5 text-button text-on-board max-lg:min-h-11"
    >
      <FileImage aria-hidden size={18} /> Show page
    </button>
  );
}

/**
 * PageCite (02 §5.4) as a button: selects the row's page (the caller's onSelect) and, below 1280, opens it in the
 * Drawer or the pushed page view. On the desktop spread it only loads the mat, never navigates.
 */
export function PageCite({ label, name, onSelect, current }: { label: string; name: string; onSelect?: () => void; current?: boolean }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        onSelect?.();
        openSource(e.currentTarget);
      }}
      aria-label={name}
      aria-current={current ? "true" : undefined}
      className={`page-cite text-caption text-board-ink underline decoration-dotted underline-offset-[3px] hover:decoration-solid ${current ? "font-bold" : ""}`}
    >
      {label}
    </button>
  );
}
