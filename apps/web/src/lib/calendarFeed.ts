// ===========================================================================
// Private calendar feed of due items (M12.1): one revocable ICS URL per aircraft that an owner adds to
// their own calendar. Built from the due engine's items, so the unconfirmed gate holds (09 §3.1): an entry
// read by AI and not yet confirmed never adds, moves or dates an event. Items with no date (No record)
// are left out. No alarms (VALARM): reminders stay with MyTailLog's own channels and their caps (D7).
// Nothing personal beyond the tail number and item names: no signer, owner or shop names.
//
// The token is 32 random bytes the database makes (0150 rotate_calendar_feed), shown once; only sha256(token) is stored. The route looks the hash
// up and compares it again in constant time; unknown, malformed, revoked and orphaned tokens get one
// identical 404. Relative imports only: tests load this file outside Next.
// ===========================================================================

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { fmtDate, type DueItem } from "./due/engine";
import { hit } from "./rateLimit";

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url, no padding
/** Requests per minute per visitor (hashed IP), the same fixed-window limiter as /r/* (lib/rateLimit.ts). */
export const FEED_RATE = 60;

/** A token of the shape 0150 makes (32 random bytes, base64url). The database makes real ones; this is for tests. */
export const newFeedToken = () => randomBytes(32).toString("base64url");
export const hashFeedToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const isFeedToken = (token: string) => TOKEN_RE.test(token);

/** The subscription URL. `webcal: true` gives the scheme calendar apps open as "subscribe". */
export function feedUrl(token: string, o: { webcal?: boolean } = {}): string {
  const origin = (process.env.NEXT_PUBLIC_SITE_URL || "https://mytaillog.com").replace(/\/$/, "");
  const url = `${origin}/api/calendar/${token}.ics`;
  return o.webcal ? url.replace(/^https?:/, "webcal:") : url;
}

// --- ICS text (RFC 5545) --------------------------------------------------------

/** TEXT value escaping (RFC 5545 §3.3.11). */
export function icsText(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");
}

const utf8Len = (ch: string) => {
  const c = ch.codePointAt(0)!;
  return c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
};

/** Fold one content line at 75 octets (RFC 5545 §3.1), never inside a UTF-8 character. CRLF + space continues. */
export function foldLine(line: string): string {
  const out: string[] = [];
  let cur = "";
  let len = 0;
  for (const ch of line) {
    const n = utf8Len(ch);
    // Continuation lines start with one space, which counts toward their 75 octets.
    if (len + n > 75) {
      out.push(cur);
      cur = " ";
      len = 1;
    }
    cur += ch;
    len += n;
  }
  out.push(cur);
  return out.join("\r\n");
}

const icsDate = (d: string) => d.replace(/-/g, "");
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const icsStamp = (t: Date) => t.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const h1 = (x: number) => (Math.round(x * 10) / 10).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** The items that go on the calendar: dated, from confirmed records. */
export function feedItems(items: DueItem[]): (DueItem & { firstDate: string })[] {
  return items.filter((i): i is DueItem & { firstDate: string } => i.status !== "no_record" && !!i.firstDate);
}

/** Stable across runs and edits: the aircraft and the item's key, nothing that changes with the due date. */
export function eventUid(aircraftId: string, itemKey: string): string {
  return `${aircraftId}-${itemKey.replace(/[^A-Za-z0-9-]/g, "-")}@mytaillog.com`;
}

function summary(tail: string, i: DueItem): string {
  if (i.status === "overdue") return `${tail}: ${i.label} ${i.source === "document" ? "expired" : "lapsed"}`;
  return i.first === "hours" && i.hours
    ? `${tail}: ${i.label} due in about ${h1(Math.max(0, i.hours.remaining))} h`
    : `${tail}: ${i.label} due`;
}

function description(i: DueItem): string {
  const lines: string[] = [];
  if (i.first === "hours" && i.hours) {
    lines.push(`Due at ${h1(i.hours.dueAt)} ${i.hours.meter}, ${h1(Math.max(0, i.hours.remaining))} h left.`);
    if (i.hours.projectedDate) lines.push("The date is projected from your recent flying.");
    if (i.calendar) lines.push(`Calendar limit ${fmtDate(i.calendar.dueDate)}.`);
  } else if (i.calendar) {
    lines.push(`Due ${fmtDate(i.calendar.dueDate)}.`);
    if (i.hours) lines.push(`Or at ${h1(i.hours.dueAt)} ${i.hours.meter}, whichever comes first.`);
  }
  const l = i.lastDone;
  if (l?.date) lines.push(`Last done ${fmtDate(l.date)}${l.pageLabel ? `, ${l.pageLabel}` : ""}.`);
  if (i.waitingEntryId) lines.push("A newer entry read by AI is waiting for review. It doesn't count until it's confirmed.");
  lines.push("From entries confirmed in MyTailLog. The paper logbooks are the legal record.");
  return lines.join("\n");
}

/** The whole feed for one aircraft: CRLF line endings, folded lines, all-day events, no alarms. */
export function buildIcs(o: { aircraftId: string; tail: string; items: DueItem[]; now: Date; site?: string }): string {
  const site = (o.site ?? "https://mytaillog.com").replace(/\/$/, "");
  const stamp = icsStamp(o.now);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//MyTailLog//Due items//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsText(`${o.tail} due items`)}`,
    `X-WR-CALDESC:${icsText(`What ${o.tail}'s confirmed records show is coming due. From MyTailLog.`)}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT6H",
    "X-PUBLISHED-TTL:PT6H",
  ];
  for (const i of feedItems(o.items)) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${eventUid(o.aircraftId, i.key)}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${icsDate(i.firstDate)}`,
      `DTEND;VALUE=DATE:${icsDate(nextDay(i.firstDate))}`,
      `SUMMARY:${icsText(summary(o.tail, i))}`,
      `DESCRIPTION:${icsText(description(i))}`,
      `URL:${site}/aircraft/${o.aircraftId}/status`,
      "TRANSP:TRANSPARENT",
      "CLASS:PRIVATE",
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}

// --- Serving -------------------------------------------------------------------

export type FeedRow = { id: string; aircraft_id: string; created_by: string; token_hash: string; revoked_at: string | null };
export type FeedAircraft = { tail: string; ownerId: string; items: DueItem[] };
export type FeedDeps = {
  /** The feed row whose token_hash equals `hash`, or null. */
  findByHash(hash: string): Promise<FeedRow | null>;
  /** The aircraft's tail, owner and due items computed for its owner, or null when it is gone. */
  loadAircraft(aircraftId: string): Promise<FeedAircraft | null>;
  /** Record that a calendar fetched the feed (best effort). */
  touch?(feedId: string): Promise<void>;
  now?: Date;
};

const NO_STORE = { "Cache-Control": "private, no-store, max-age=0", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" };
const notFound = () => new Response("Not found\n", { status: 404, headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" } });

/** Constant-time equality of two sha256 hex digests. */
function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === 32 && y.length === 32 && timingSafeEqual(x, y);
}

/**
 * GET /api/calendar/<token>.ics. `visitorKey` is the hashed IP the rate limit counts. The feed is served
 * only for the aircraft its own row names, only while the row is live and its maker still owns the aircraft.
 */
export async function serveFeed(rawToken: string, visitorKey: string, deps: FeedDeps): Promise<Response> {
  const wait = hit(`ics:${visitorKey}`, FEED_RATE, 60_000);
  if (wait) return new Response("Too many requests\n", { status: 429, headers: { ...NO_STORE, "Retry-After": String(wait), "Content-Type": "text/plain; charset=utf-8" } });
  const token = rawToken.replace(/\.ics$/i, "");
  if (!isFeedToken(token)) return notFound();
  const hash = hashFeedToken(token);
  const row = await deps.findByHash(hash);
  if (!row || !sameHash(row.token_hash, hash) || row.revoked_at) return notFound();
  const aircraft = await deps.loadAircraft(row.aircraft_id);
  // A transfer revokes the feed (0150 trigger); this also covers a row left live by any other path.
  if (!aircraft || aircraft.ownerId !== row.created_by) return notFound();
  await deps.touch?.(row.id).catch(() => {});
  const body = buildIcs({ aircraftId: row.aircraft_id, tail: aircraft.tail, items: aircraft.items, now: deps.now ?? new Date() });
  return new Response(body, {
    status: 200,
    headers: {
      ...NO_STORE,
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `inline; filename="${aircraft.tail.replace(/[^A-Za-z0-9-]/g, "") || "aircraft"}.ics"`,
    },
  });
}
