"use client";

import Link from "next/link";
import { useRouter, useSelectedLayoutSegments } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronsUpDown,
  CircleUserRound,
  Droplet,
  FilePlus2,
  FileText,
  Flag,
  ListChecks,
  Pencil,
  Plane,
  PlaneLanding,
  Plus,
  Search,
  Share2,
  Upload,
  Warehouse,
  Wrench,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { sectionFor } from "@/lib/uiV2";
import { inField, openShortcutSheet, singleKeysOn } from "@/ui/Shortcuts";
import { overlayOpen } from "@/ui/keys";
import { NotificationInbox, useUnread } from "@/ui/NotificationInbox";
import type { RailTab } from "@/lib/v2/rail";
import { ROLE_LINE, switchPath, type ShelfRole } from "@/lib/v2/switcher";
import { openLogFlight } from "@/ui/LogFlightDialog";
import { classicDesignAvailable } from "@/lib/uiV2";
import { ADD_MENU } from "@/lib/v2/addMenu";

export type RailAircraft = { id: string; tail: string; model: string; role?: ShelfRole };

type Props = {
  aircraftId: string;
  tail: string;
  plateLine: string;
  tabs: RailTab[];
  aircraft: RailAircraft[];
  canEdit: boolean;
  userShortName: string;
  isAdmin?: boolean;
};

const ADD_ICONS: Record<string, typeof Plane> = { F: PlaneLanding, O: Droplet, P: Upload, S: Flag, D: FilePlus2, W: Pencil };
/** The Add menu (lib/v2/addMenu: C6's six items in order) with each item's icon. */
export const ADD_ITEMS = ADD_MENU.map((item) => ({ ...item, icon: ADD_ICONS[item.key] ?? Plus }));

/** SectionIcon (02 §9.8) for the six SectionTabs; the tablet IconRail shows it above the tab's 12px label. */
const SECTION_ICON: Record<RailTab["section"], typeof Plane> = {
  status: ListChecks,
  books: BookOpen,
  maint: Wrench,
  aircraft: Plane,
  docs: FileText,
  share: Share2,
};

/**
 * The binder cover (02 §3.1–3.7): plate and switcher, six section tabs, Search / Add / Account. By band (03 §15):
 * 216px from 1280, 184px at 1024-1279, and at 768-1023 the 72px IconRail (tail only, icon tabs with 12px labels, the
 * review flag as a count badge, icon-only foot with tooltips). Below 768 the phone shell replaces it.
 */
export function Rail({ aircraftId, tail, plateLine, tabs, aircraft, canEdit, userShortName, isAdmin }: Props) {
  const segments = useSelectedLayoutSegments();
  const open = sectionFor(segments[0]);
  const router = useRouter();
  const [menu, setMenu] = useState<null | "switch" | "add" | "account">(null);
  const a = `/aircraft/${aircraftId}`;
  const verdicts = useFleetVerdicts(menu === "switch");

  // `N` add and the letters inside the add menu (03 §8); `/`, `?` and `g` live in Shortcuts. Never while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || inField(e.target) || !singleKeysOn()) return;
      if (menu === "add") {
        const item = ADD_ITEMS.find((i) => i.key === e.key.toUpperCase());
        if (item) {
          e.preventDefault();
          setMenu(null);
          if (item.dialog) openLogFlight(item.dialog);
          else router.push(`${a}/${item.path}`);
        }
        return;
      }
      if ((e.key === "n" || e.key === "N") && canEdit && !overlayOpen()) {
        e.preventDefault();
        setMenu("add");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu, canEdit, router, a]);

  const total = tabs.reduce((s, t) => s + t.weight, 0) || 1;

  return (
    <aside className="rail flex h-dvh shrink-0 flex-col gap-1 bg-cover pt-[18px] pb-4 pl-[14px] text-on-cover max-md:hidden md:max-lg:w-[72px] md:max-lg:pl-0 lg:max-xl:w-[184px] xl:w-[216px]" data-band-rail="">
      <Popover
        open={menu === "switch"}
        onClose={() => setMenu(null)}
        trigger={(ref) => (
          <button
            ref={ref}
            type="button"
            aria-haspopup="menu"
            aria-expanded={menu === "switch"}
            aria-label={`${tail}, ${plateLine}. Switch aircraft`}
            onClick={() => setMenu(menu === "switch" ? null : "switch")}
            className={`state-layer block w-full rounded-tab pt-0.5 pr-[14px] pb-3.5 pl-1 text-left md:max-lg:min-h-11 md:max-lg:px-1 md:max-lg:pb-2 md:max-lg:text-center ${menu === "switch" ? "bg-cover-2" : ""}`}
          >
            <span className="flex items-center justify-between text-[24px] leading-[1.1] font-extrabold tracking-[.02em] md:max-lg:justify-center md:max-lg:text-[14px] md:max-lg:tracking-normal md:max-lg:break-all">
              {tail}
              <ChevronsUpDown aria-hidden size={16} className={`md:max-lg:hidden ${menu === "switch" ? "" : "opacity-60"}`} />
            </span>
            <span className="block truncate text-[13px] text-on-cover-2 md:max-lg:hidden">{plateLine}</span>
          </button>
        )}
      >
        <div role="menu" aria-label="Aircraft" aria-busy={verdicts.state === "loading"} className="w-[300px] py-2">
          {verdicts.state === "error" && <p role="status" className="px-[14px] pb-1 text-[14px] text-ink-3">Couldn&apos;t check what&apos;s due. You can still open each aircraft.</p>}
          {verdicts.state === "ready" && verdicts.limit != null && aircraft.length > verdicts.limit && (
            <p role="status" className="px-[14px] pb-1 text-[14px] text-ink-3">What&apos;s due is shown for the first {verdicts.limit} aircraft.</p>
          )}
          {aircraft.map((x) => (
            <Link
              key={x.id}
              role="menuitem"
              aria-current={x.id === aircraftId ? "true" : undefined}
              href={`/aircraft/${x.id}/${switchPath(segments)}`}
              onClick={() => setMenu(null)}
              className={`state-layer flex min-h-14 items-center justify-between gap-3 px-[14px] py-2 ${x.id === aircraftId ? "bg-leaf-2" : ""}`}
            >
              <span className="min-w-0">
                <span className="block text-[16px] font-bold text-ink">{x.tail}</span>
                <span className="block truncate text-[14px] text-ink-3">{[x.model, x.role ? ROLE_LINE[x.role] : ""].filter(Boolean).join(" · ")}</span>
                <span className="block truncate text-[14px] text-ink-2">{verdicts.state === "ready" ? verdicts.byId.get(x.id) ?? "" : verdicts.state === "loading" ? "Checking what's due…" : ""}</span>
              </span>
              {x.id === aircraftId && <Check aria-hidden size={16} />}
            </Link>
          ))}
          <hr className="my-1 border-rule" />
          <Link role="menuitem" href="/hangar" className="state-layer flex min-h-11 items-center gap-2.5 px-[14px] text-[15px] font-semibold">
            <Warehouse aria-hidden size={18} /> Hangar
          </Link>
          <Link role="menuitem" href="/aircraft/new" className="state-layer flex min-h-11 items-center gap-2.5 px-[14px] text-[15px] font-semibold">
            <Plus aria-hidden size={18} /> Add an aircraft
          </Link>
        </div>
      </Popover>

      <nav aria-label="Aircraft sections" className="flex max-h-[620px] min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
        {tabs.map((t) => {
          const isOpen = open === t.section;
          const name = [t.label, ...t.lines, t.flag].filter(Boolean).join(", ");
          const Icon = SECTION_ICON[t.section];
          return (
            <Link
              key={t.section}
              href={t.href}
              data-section={t.section}
              aria-current={isOpen ? "page" : undefined}
              aria-label={name}
              // Content height first, then a √n share of the free rail height (02 §3.4 height rule).
              style={{ flex: `${(t.weight / total) * 6} 0 auto` }}
              className={`state-layer relative flex max-h-[180px] min-h-[50px] flex-col gap-px rounded-l-tab bg-board py-[11px] pl-3 text-on-board md:max-lg:mr-0 md:max-lg:h-14 md:max-lg:min-h-14 md:max-lg:flex-[0_0_56px]! md:max-lg:items-center md:max-lg:justify-center md:max-lg:gap-0.5 md:max-lg:rounded-none md:max-lg:py-1 md:max-lg:pr-0 md:max-lg:pl-0 ${
                isOpen ? "mr-0 pr-6" : "mr-3 pr-3"
              }`}
            >
              <Icon aria-hidden size={20} className="hidden md:max-lg:block" />
              {/* 72px tab: a long label ("Maintenance") hyphenates onto a second line inside the tab instead of overflowing it. */}
              <span className="text-tab md:max-lg:max-w-full md:max-lg:px-0.5 md:max-lg:text-center md:max-lg:text-[12px] md:max-lg:leading-none md:max-lg:font-semibold md:max-lg:break-words md:max-lg:hyphens-auto">
                {t.label}
              </span>
              {t.lines.map((l) => (
                <span key={l} className="text-tab-sub truncate max-lg:max-w-[130px] md:max-lg:hidden">
                  {l}
                </span>
              ))}
              {/* WEB-21: the review count is work waiting, not an alarm, so it is ink; vermilion is for overdue and errors. */}
              {t.flag && (
                <span data-review-flag className={`absolute top-2.5 rounded-leaf bg-ink px-1.5 py-px text-[12px] font-bold text-leaf md:max-lg:hidden ${isOpen ? "right-3" : "right-[22px]"}`}>
                  {t.flag}
                </span>
              )}
              {t.flagCount != null && (
                // Tablet: the flag becomes a count badge on the icon (03 §15); the tab's name still says "n to review".
                <span aria-hidden className="absolute top-1 right-1.5 hidden min-w-5 rounded-leaf bg-alarm px-1 text-center text-[12px] leading-5 font-bold text-on-alarm md:max-lg:block">
                  {t.flagCount}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      <nav aria-label="Tools" className="mt-auto grid gap-2 pr-[14px] md:max-lg:px-3">
        <Link
          href={`${a}/ask`}
          aria-keyshortcuts="/"
          title="Search or ask (/)"
          className={`state-layer flex h-[42px] items-center gap-2.5 rounded-tab bg-cover-2 px-3 text-[15px] font-semibold ${TABLET_ICON_BUTTON}`}
        >
          <Search aria-hidden size={18} className="shrink-0" /> <span className="md:max-lg:sr-only">Search or ask</span>
          <KeyHint>/</KeyHint>
        </Link>
        {canEdit && (
          <Popover
            open={menu === "add"}
            onClose={() => setMenu(null)}
            placement="up"
            trigger={(ref) => (
              <button
                ref={ref}
                type="button"
                aria-haspopup="menu"
                aria-expanded={menu === "add"}
                aria-keyshortcuts="N"
                title="Add (N)"
                onClick={() => setMenu(menu === "add" ? null : "add")}
                className={`state-layer flex h-[42px] items-center gap-2.5 rounded-tab bg-on-cover px-3 text-[15px] font-semibold text-cover ${TABLET_ICON_BUTTON}`}
              >
                <Plus aria-hidden size={18} className="shrink-0" /> <span className="md:max-lg:sr-only">Add</span>
                <KeyHint dark>N</KeyHint>
              </button>
            )}
          >
            <div role="menu" aria-label={`Add to ${tail}`} className="w-[360px] py-2">
              <p className="px-4 py-2 text-[15px] font-bold">Add to {tail}</p>
              {ADD_ITEMS.map((item) => (
                <Link
                  key={item.key}
                  role="menuitem"
                  href={`${a}/${item.path}`}
                  onClick={(e) => {
                    setMenu(null);
                    if (item.dialog) {
                      e.preventDefault();
                      openLogFlight(item.dialog);
                    }
                  }}
                  className="state-layer grid min-h-14 grid-cols-[36px_1fr_auto] items-center gap-3 px-4 py-2"
                >
                  <span data-section={item.section} className="flex size-9 items-center justify-center rounded-control bg-board text-on-board">
                    <item.icon aria-hidden size={18} />
                  </span>
                  <span>
                    <span className="block text-[16px] font-bold">{item.label}</span>
                    <span className="block text-[14px] text-ink-3">{item.detail}</span>
                  </span>
                  <KeyHint light>{item.key}</KeyHint>
                </Link>
              ))}
              <p className="px-4 py-2 text-[13px] text-ink-3">Each colour is the tab where it will be filed.</p>
            </div>
          </Popover>
        )}
        <AccountButton
          open={menu === "account"}
          onToggle={() => setMenu(menu === "account" ? null : "account")}
          onClose={() => setMenu(null)}
          name={userShortName}
          next={`${a}/status`}
          aircraftId={aircraftId}
          isAdmin={isAdmin}
          tablet
        />
      </nav>
    </aside>
  );
}

/**
 * The account button and its menu (03 §5.3), with the notification inbox one step in (§5.4). An ink dot (not the
 * alarm colour) marks unread notifications.
 */
export function AccountButton({
  open,
  onToggle,
  onClose,
  name,
  tablet,
  ...menu
}: { open: boolean; onToggle: () => void; onClose: () => void; name: string; tablet?: boolean } & Omit<Parameters<typeof AccountMenu>[0], "unread" | "onInbox">) {
  const [unread, setUnread] = useUnread();
  const [inbox, setInbox] = useState(false);
  const close = () => {
    setInbox(false);
    onClose();
  };
  return (
    <Popover
      open={open}
      onClose={close}
      placement="up"
      trigger={(ref) => (
        <button
          ref={ref}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={unread ? `${name}, ${unread} unread notifications` : undefined}
          title={tablet ? `Account: ${name}` : undefined}
          onClick={() => (open ? close() : onToggle())}
          className={`state-layer flex h-[42px] items-center gap-2.5 rounded-tab px-3 text-[15px] font-semibold ${tablet ? TABLET_ICON_BUTTON : ""}`}
        >
          <span className="relative">
            <CircleUserRound aria-hidden size={18} />
            {!!unread && <span aria-hidden className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-on-cover ring-2 ring-cover" />}
          </span>
          <span className={`truncate ${tablet ? "md:max-lg:sr-only" : ""}`}>{name}</span>
        </button>
      )}
    >
      {inbox ? <NotificationInbox onRead={setUnread} /> : <AccountMenu {...menu} unread={unread} onInbox={() => setInbox(true)} />}
    </Popover>
  );
}

export function AccountMenu({
  next,
  aircraftId,
  isAdmin,
  unread,
  onInbox,
}: {
  next: string;
  aircraftId?: string;
  isAdmin?: boolean;
  unread: number | null;
  onInbox: () => void;
}) {
  const router = useRouter();
  const item = "state-layer flex min-h-11 w-full items-center px-4 text-left text-[15px] font-semibold";
  return (
    <div role="menu" aria-label="Account" className="max-h-[80vh] w-[280px] overflow-auto py-2">
      <button role="menuitem" type="button" className={item} onClick={onInbox}>
        Notifications
        {!!unread && <span className="ml-auto rounded-leaf bg-ink px-1.5 text-[13px] font-bold text-leaf">{unread}</span>}
      </button>
      <Link role="menuitem" href="/account/settings" className={item}>
        Settings
      </Link>
      <Link role="menuitem" href={aircraftId ? `/account/data?aircraft=${aircraftId}` : "/account/data"} className={item}>
        Import and export
      </Link>
      <Link role="menuitem" href="/hangar" className={item}>
        Hangar
      </Link>
      <button role="menuitem" type="button" className={item} onClick={openShortcutSheet}>
        Keyboard shortcuts <KeyHint light>?</KeyHint>
      </button>
      <hr className="my-1 border-rule" />
      <Link role="menuitem" href="/help" className={item}>
        Help
      </Link>
      <Link role="menuitem" href="/whats-new" className={item}>
        What&apos;s new
      </Link>
      <Link role="menuitem" href="/developers" className={item}>
        Developer API
      </Link>
      {isAdmin && (
        <Link role="menuitem" href="/admin" className={item}>
          Admin
        </Link>
      )}
      <p className="px-4 pt-3 pb-1 text-[13px] font-bold text-ink-3">Appearance</p>
      {/* POST, so the choice is saved to the profile and a link elsewhere cannot change it. */}
      {(["system", "light", "dark"] as const).map((t) => (
        <form key={t} method="post" action="/api/ui" className="contents">
          <input type="hidden" name="theme" value={t} />
          <input type="hidden" name="next" value={next} />
          <button role="menuitem" type="submit" className={item}>
            {t === "system" ? "Match system" : t === "light" ? "Light" : "Dark"}
          </button>
        </form>
      ))}
      <hr className="my-1 border-rule" />
      {classicDesignAvailable() && <form method="post" action="/api/ui" className="contents">
        <input type="hidden" name="design" value="v1" />
        <input type="hidden" name="next" value={next} />
        <button role="menuitem" type="submit" className={item}>
          Switch back to the earlier design
        </button>
      </form>}
      <button
        role="menuitem"
        type="button"
        className={item}
        onClick={async () => {
          await createClient().auth.signOut();
          router.push("/login");
          router.refresh();
        }}
      >
        Sign out
      </button>
    </div>
  );
}

/** RailFoot at 768-1023: a 44px icon button whose label moves to a tooltip and the accessible name (03 §15). */
const TABLET_ICON_BUTTON = "md:max-lg:h-11 md:max-lg:justify-center md:max-lg:gap-0 md:max-lg:px-0 md:max-lg:[&_.key-hint]:hidden";

export function KeyHint({ children, dark, light }: { children: React.ReactNode; dark?: boolean; light?: boolean }) {
  return (
    <span
      aria-hidden
      className={`key-hint ml-auto rounded-leaf border px-[5px] py-[3px] text-[12px] leading-none font-semibold ${
        dark ? "border-rule-2 text-ink-3" : light ? "border-rule-2 text-ink-3" : "border-on-cover-2/50 text-on-cover-2"
      }`}
    >
      {children}
    </span>
  );
}

/** Leaf-coloured menu anchored to its trigger. Escape and outside clicks close it and return focus. */
export function Popover({
  open,
  onClose,
  trigger,
  children,
  placement = "down",
}: {
  open: boolean;
  onClose: () => void;
  trigger: (ref: React.RefObject<HTMLButtonElement | null>) => React.ReactNode;
  children: React.ReactNode;
  placement?: "down" | "up";
}) {
  const ref = useRef<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        ref.current?.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const items = [...(panel.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
        const i = items.indexOf(document.activeElement as HTMLElement);
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
        e.preventDefault();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (!panel.current?.contains(e.target as Node) && !ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [open, onClose]);
  return (
    <div className="relative">
      {trigger(ref)}
      {open && (
        <div
          ref={panel}
          className={`absolute z-50 rounded-control bg-leaf text-ink shadow-[0_8px_24px_-8px_rgba(0,0,0,.5)] ${
            placement === "up" ? "bottom-0 left-[calc(100%+8px)]" : "top-[calc(100%+4px)] left-0"
          }`}
        >
          {children}
        </div>
      )}
    </div>
  );
}

type Verdicts = { state: "idle" | "loading" | "ready" | "error"; byId: Map<string, string | null>; limit?: number };

/** Each aircraft's verdict line for the switcher, fetched the first time it opens (W-SWITCH-01 loading and error states). */
function useFleetVerdicts(open: boolean): Verdicts {
  const [v, setV] = useState<Verdicts>({ state: "idle", byId: new Map() });
  const started = useRef(false);
  useEffect(() => {
    if (!open || started.current) return;
    started.current = true;
    // The rail stays mounted while the menu opens and closes, so the request is never abandoned half way.
    const go = async () => {
      await Promise.resolve();
      setV((cur) => ({ ...cur, state: "loading" }));
      try {
        const res = await fetch("/api/me/fleet", { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { aircraft?: { id: string; verdict: string | null }[]; limit?: number; truncated?: boolean };
        setV({ state: "ready", byId: new Map((body.aircraft ?? []).map((x) => [x.id, x.verdict])), limit: body.truncated ? body.limit : undefined });
      } catch {
        started.current = false; // the next open tries again
        setV({ state: "error", byId: new Map() });
      }
    };
    void go();
  }, [open]);
  return v;
}
