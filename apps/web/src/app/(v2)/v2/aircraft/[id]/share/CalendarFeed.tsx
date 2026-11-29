"use client";

import { useActionState } from "react";
import { buttonClass } from "@/ui/Button";
import { ConfirmSubmit } from "@/ui/ConfirmSubmit";
import { Notice } from "@/ui/Form";
import { changeCalendarFeed, type FeedState } from "./calendarActions";
import { CopyLink } from "./ShareForms";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;

/**
 * Share › Calendar feed (M12.1, owner only): one private ICS link per aircraft with the confirmed due items, no alerts.
 * The link is shown once, right after it is made; afterwards the owner can make a new one or turn it off.
 */
export function CalendarFeed({ aircraftId, tail, live }: { aircraftId: string; tail: string; live: { createdAt: string; lastFetchedAt: string | null } | null }) {
  const [state, act, busy] = useActionState<FeedState, FormData>(changeCalendarFeed.bind(null, aircraftId), null);
  const fresh = state && "url" in state ? state : null;
  const turnedOff = !!state && "off" in state;
  const isLive = !!fresh || (!!live && !turnedOff);
  const error = state && "error" in state ? state.error : null;

  return (
    <div className="grid gap-3">
      <p className="text-body text-ink-2">
        Add {tail}&apos;s due items to your own calendar: confirmed items only, no alerts. Anyone with the link can see the item names
        and dates, so keep it to yourself.
      </p>
      {error && <Notice tone="alarm">{error}</Notice>}
      {fresh && (
        <section aria-label="Calendar link" className="grid gap-2 rounded-[var(--radius-s)] bg-leaf-2 p-3">
          <Notice>Copy it now. MyTailLog shows this link only once.</Notice>
          <code className="w-full break-all text-caption">{fresh.url}</code>
          <div className="flex flex-wrap items-center gap-2">
            <CopyLink url={fresh.url} />
            <a href={fresh.webcal} className={buttonClass("secondary", "s")}>Open in your calendar app</a>
          </div>
        </section>
      )}
      {!fresh && isLive && live && (
        <p className="text-small text-ink-3">
          On since {day(live.createdAt)}. {live.lastFetchedAt ? `Last read by a calendar ${day(live.lastFetchedAt)}.` : "Not read by a calendar yet."}
        </p>
      )}
      {turnedOff && <Notice>Calendar link turned off. Calendars that added it stop updating.</Notice>}
      <div className="flex flex-wrap items-center gap-2">
        {isLive ? (
          <>
            <form action={act}>
              <input type="hidden" name="op" value="make" />
              <ConfirmSubmit
                label="Make a new link"
                question="Make a new calendar link? The current link stops working, so calendars that added it stop updating."
                confirmLabel="Make a new link"
                variant="secondary"
                danger={false}
              />
            </form>
            <form action={act}>
              <input type="hidden" name="op" value="off" />
              <ConfirmSubmit label="Turn off" question={`Turn off ${tail}'s calendar link? Calendars that added it stop updating.`} confirmLabel="Turn off link" />
            </form>
          </>
        ) : (
          <form action={act}>
            <input type="hidden" name="op" value="make" />
            <button type="submit" disabled={busy} className={buttonClass("secondary", "s")}>
              Make a calendar link
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
