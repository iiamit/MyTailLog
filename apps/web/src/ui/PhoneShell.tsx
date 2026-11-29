"use client";

import Link from "next/link";
import { useSelectedLayoutSegments } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { BookOpen, Check, ChevronDown, CircleUserRound, ListChecks, Plane, Plus, Search, Share2, Warehouse, Wifi, WifiOff, Wrench, X } from "lucide-react";
import { sectionFor } from "@/lib/uiV2";
import type { RailTab } from "@/lib/v2/rail";
import { phoneTabs, type PhoneTab } from "@/lib/v2/shell";
import { NotificationInbox, useUnread } from "@/ui/NotificationInbox";
import { useOnline } from "@/ui/OfflineStrip";
import { ADD_ITEMS, AccountMenu, type RailAircraft } from "@/ui/Rail";
import { openLogFlight } from "@/ui/LogFlightDialog";

/**
 * The phone-width web shell (below 768, 03 §15; 02 §9): PhoneHeader on the section colour, the board in between,
 * PhoneTabBar at the bottom and the AddButton over the board. Everything the rail offers on wider screens is here:
 * the switcher (and the way back to the hangar), Search or ask, Add, and the account menu with Switch back.
 */

/** A bottom sheet (02 §9.9) on the native <dialog>: modal, Escape and the scrim close it, focus returns to the trigger. */
export function Sheet({ open, onClose, label, children }: { open: boolean; onClose: () => void; label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onClose={onClose}
      onClick={(e) => {
        // The scrim is the dialog box itself; a followed link also closes the sheet.
        if (e.target === ref.current || (e.target as HTMLElement).closest("a[href]")) onClose();
      }}
      className="phone-sheet fixed inset-x-0 top-auto bottom-0 m-0 max-h-[85dvh] w-full max-w-none overflow-auto rounded-t-[12px] bg-leaf p-0 pb-[env(safe-area-inset-bottom)] text-ink shadow-[0_-8px_24px_-8px_rgba(0,0,0,.5)] backdrop:bg-[rgba(15,16,20,.5)]"
    >
      <div className="flex items-center justify-between px-4 pt-3">
        <p className="text-[17px] font-bold">{label}</p>
        <button type="button" onClick={onClose} aria-label="Close" className="state-layer inline-flex size-11 items-center justify-center rounded-control">
          <X aria-hidden size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}

type HeaderProps = {
  aircraftId: string;
  tail: string;
  plateLine: string;
  aircraft: RailAircraft[];
  userShortName: string;
  isAdmin?: boolean;
};

/** PhoneHeader, top-level variant (02 §9.1): tail line with the switcher and sync state, Search or ask, account. */
export function PhoneHeader({ aircraftId, tail, plateLine, aircraft, userShortName, isAdmin }: HeaderProps) {
  const segments = useSelectedLayoutSegments();
  const open = sectionFor(segments[0]);
  const online = useOnline();
  const [sheet, setSheet] = useState<null | "switch" | "account">(null);
  const [inbox, setInbox] = useState(false);
  const [unread, setUnread] = useUnread();
  const a = `/aircraft/${aircraftId}`;
  const close = () => {
    setSheet(null);
    setInbox(false);
  };
  return (
    <header
      data-section={open === "docs" ? "aircraft" : (open ?? "status")}
      className="phone-header flex items-center justify-between gap-3 bg-board px-3 pt-[max(6px,env(safe-area-inset-top))] text-on-board md:hidden"
    >
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={sheet === "switch"}
        aria-label={`${tail}, ${plateLine}, ${online ? "online" : "offline"}. Switch aircraft`}
        onClick={() => setSheet("switch")}
        className="state-layer -ml-1 inline-flex min-h-11 min-w-0 items-center gap-1 rounded-control px-1 text-[15px] font-semibold text-on-board-2"
      >
        <span className="text-[17px] font-extrabold tracking-[.02em] text-on-board">{tail}</span>
        <ChevronDown aria-hidden size={16} />
        <span className="ml-2 inline-flex items-center gap-1 text-[13px] font-medium">
          {online ? <Wifi aria-hidden size={14} /> : <WifiOff aria-hidden size={14} />}
          {online ? "Online" : "Offline"}
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-2">
        <Link
          href={`${a}/ask`}
          aria-label="Search or ask"
          className="state-layer inline-flex size-11 items-center justify-center rounded-control bg-[color-mix(in_srgb,var(--on-board)_20%,transparent)]"
        >
          <Search aria-hidden size={20} />
        </Link>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={sheet === "account"}
          aria-label={unread ? `Account, ${userShortName}, ${unread} unread notifications` : `Account, ${userShortName}`}
          onClick={() => setSheet("account")}
          className="state-layer relative inline-flex size-11 items-center justify-center rounded-control"
        >
          <CircleUserRound aria-hidden size={24} />
          {!!unread && <span aria-hidden className="absolute top-2 right-2 size-2 rounded-full bg-on-board ring-2 ring-[var(--board)]" />}
        </button>
      </div>

      <Sheet open={sheet === "switch"} onClose={close} label="Aircraft">
        <nav aria-label="Aircraft" className="pb-2">
          {aircraft.map((x) => (
            <Link
              key={x.id}
              href={`/aircraft/${x.id}/${segments[0] && sectionFor(segments[0]) ? segments[0] : "status"}`}
              aria-current={x.id === aircraftId ? "true" : undefined}
              className={`state-layer flex min-h-14 items-center justify-between gap-3 px-4 py-2 ${x.id === aircraftId ? "bg-leaf-2" : ""}`}
            >
              <span className="min-w-0">
                <span className="block text-[16px] font-bold">{x.tail}</span>
                <span className="block truncate text-[14px] text-ink-3">{x.model}</span>
              </span>
              {x.id === aircraftId && <Check aria-hidden size={16} />}
            </Link>
          ))}
          <hr className="my-1 border-rule" />
          <Link href="/hangar" className="state-layer flex min-h-12 items-center gap-2.5 px-4 text-[16px] font-semibold">
            <Warehouse aria-hidden size={18} /> Hangar
          </Link>
          <Link href="/aircraft/new" className="state-layer flex min-h-12 items-center gap-2.5 px-4 text-[16px] font-semibold">
            <Plus aria-hidden size={18} /> Add an aircraft
          </Link>
        </nav>
      </Sheet>

      <Sheet open={sheet === "account"} onClose={close} label={userShortName}>
        {inbox ? (
          <NotificationInbox onRead={setUnread} />
        ) : (
          <AccountMenu next={`${a}/status`} aircraftId={aircraftId} isAdmin={isAdmin} unread={unread} onInbox={() => setInbox(true)} />
        )}
      </Sheet>
    </header>
  );
}

const TAB_ICON: Record<PhoneTab["section"], typeof Plane> = {
  status: ListChecks,
  books: BookOpen,
  maint: Wrench,
  aircraft: Plane,
  share: Share2,
};

/** PhoneTabBar (02 §9.4): Status, Logbooks, Maint., Aircraft, Share hanging from the bar's top edge. */
export function PhoneTabBar({ tabs }: { tabs: RailTab[] }) {
  const open = sectionFor(useSelectedLayoutSegments()[0]);
  const five = phoneTabs(tabs, open);
  return (
    <nav aria-label="Aircraft sections" className="phone-tabs shrink-0 bg-cover px-2 pb-[max(10px,env(safe-area-inset-bottom))] md:hidden">
      <ul className="grid grid-cols-5 items-start gap-1">
        {five.map((t) => {
          const Icon = TAB_ICON[t.section];
          return (
            <li key={t.section}>
              <Link
                href={t.href}
                data-section={t.section}
                aria-current={t.current ? "page" : undefined}
                aria-label={t.name}
                className={`state-layer relative flex flex-col items-center justify-center gap-[3px] bg-board text-[12px] font-bold text-on-board ${
                  t.current ? "-mt-2 h-[58px] rounded-[5px]" : "h-[50px] rounded-b-[5px] opacity-[.92]"
                }`}
              >
                <Icon aria-hidden size={21} />
                {t.label}
                {t.badge ? (
                  <span aria-hidden data-review-flag className="absolute top-1 right-1 min-w-4 rounded-full bg-ink px-1 text-center text-[12px] leading-4 font-bold text-leaf">
                    {t.badge}
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** AddButton (02 §9.8): the square ink button over the board, opening "Add to {tail}". Owners and editors only. */
export function AddButton({ aircraftId, tail }: { aircraftId: string; tail: string }) {
  const [open, setOpen] = useState(false);
  const a = `/aircraft/${aircraftId}`;
  return (
    <>
      {/* The wrapper places the button: .state-layer makes its own box position: relative. */}
      <div className="phone-add absolute right-4 bottom-4 z-30 md:hidden">
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label="Add"
          onClick={() => setOpen(true)}
          className="state-layer inline-flex size-[60px] items-center justify-center rounded-[6px] bg-ink text-leaf shadow-[0_8px_18px_-8px_rgba(0,0,0,.7)]"
        >
          <Plus aria-hidden size={28} />
        </button>
      </div>
      <Sheet open={open} onClose={() => setOpen(false)} label={`Add to ${tail}`}>
        <ul className="pb-2">
          {ADD_ITEMS.map((item) => (
            <li key={item.key}>
              <Link
                href={`${a}/${item.path}`}
                onClick={(e) => {
                  if (!item.dialog) return;
                  e.preventDefault();
                  setOpen(false);
                  openLogFlight(item.dialog);
                }}
                className="state-layer grid min-h-14 grid-cols-[44px_1fr] items-center gap-3 px-4 py-2"
              >
                <span data-section={item.section} className="flex size-11 items-center justify-center rounded-control bg-board text-on-board">
                  <item.icon aria-hidden size={20} />
                </span>
                <span>
                  <span className="block text-[16px] font-bold">{item.label}</span>
                  <span className="block text-[14px] text-ink-3">{item.detail}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <p className="px-4 pb-3 text-[13px] text-ink-3">Each colour is the tab where it will be filed.</p>
      </Sheet>
    </>
  );
}
