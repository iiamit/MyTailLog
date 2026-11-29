import type { Room } from "@/lib/recordRoom";

// ===========================================================================
// Recipient loops (GRO-02): the one quiet line a person who received a link sees about MyTailLog itself. A mechanic
// on /m, a buyer or anyone else in a record room. First-party attribution only: each link carries a ?ref= tag that
// the proxy turns into the visitor's first-touch source (lib/signupSource.ts); no script, no pixel. App voice
// (12-copy-and-voice.md): calm, exact, nothing promised that the product doesn't do.
// ===========================================================================

export const SITE = "https://mytaillog.com";
export const loopHref = (ref: "mechanic-link" | "record-room") => `${SITE}/?ref=${ref}`;
/** The buyer's link opens account creation directly (/login?mode=create), with the same first-touch tag. */
export const BUYER_SIGNUP_HREF = `${SITE}/login?mode=create&ref=record-room-buyer`;
/** The public sample room's link has its own tag, so the admin funnel counts it apart from rooms owners send. */
export const SAMPLE_SIGNUP_HREF = `${SITE}/login?mode=create&ref=sample-room`;

/**
 * A room made for a buyer: the buyer preset, or any room that carries the pre-buy dossier. Its visitor may soon own
 * the aircraft, so the line says the index can move with it.
 */
export const isBuyerRoom = (room: Pick<Room, "audience" | "include_dossier">) => room.audience === "buyer" || room.include_dossier;

const link = "font-semibold underline decoration-dotted";

/** The mechanic link page's footer: the legal line, then one line for the mechanic reading it. */
export function MechanicLinkFooter() {
  return (
    <footer className="mt-6 space-y-1.5 border-t border-rule pt-4 text-small text-ink-3">
      <p>The paper logbooks are the legal record. This page shows what the owner chose to share.</p>
      <p>
        Your customers can keep their logbooks indexed like this, free.{" "}
        <a href={loopHref("mechanic-link")} className={`${link} text-ink-2`}>mytaillog.com</a>
      </p>
    </footer>
  );
}

/**
 * The record room's line about MyTailLog. In a buyer's room it says the owner can transfer the index and its pages
 * (a buyer with no account gets a link to accept it after signing up, 0195); in any other
 * room, or on a link that has ended (`room` null), it is the general prompt. `place` is where it sits: inside "In this
 * room" on the map, or under the leaf. The public sample room (`sample`) says what it is and tags its link apart.
 */
export function RoomLoop({ room, tail, place, sample = false }: {
  room: Pick<Room, "audience" | "include_dossier"> | null; tail?: string; place: "aside" | "footer"; sample?: boolean;
}) {
  const buyer = !!room && !!tail && isBuyerRoom(room);
  const tone = place === "aside" ? "text-ink-2" : "text-on-cover-2";
  const strong = place === "aside" ? "text-ink" : "text-on-cover";
  if (sample && room) {
    return (
      <p className={`text-small ${tone}`}>
        This is a sample record room on a demo aircraft. Owners share rooms like it with a buyer or an IA, free.{" "}
        <a href={SAMPLE_SIGNUP_HREF} className={`${link} ${strong}`}>Make a free account</a>
      </p>
    );
  }
  return buyer ? (
    <p className={`text-small ${tone}`}>
      If you buy {tail}, the owner can transfer this index and its pages to you, even before you have an account. It moves to a free MyTailLog account in your name.{" "}
      <a href={BUYER_SIGNUP_HREF} className={`${link} ${strong}`}>Make a free account</a>
    </p>
  ) : (
    <p className={`text-small ${tone}`}>
      Kept with MyTailLog, a free and open-source logbook index for aircraft owners.{" "}
      <a href={loopHref("record-room")} className={`${link} ${strong}`}>Track your own aircraft</a>
    </p>
  );
}
