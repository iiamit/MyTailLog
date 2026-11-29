import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import ICAL from "ical.js";
import { computeStatus, type DueInput, type DueItem } from "../src/lib/due/engine";
import {
  buildIcs, eventUid, feedItems, feedUrl, foldLine, hashFeedToken, icsText, isFeedToken, newFeedToken, serveFeed,
  type FeedDeps, type FeedRow,
} from "../src/lib/calendarFeed";

// M12.1 private calendar feed: RFC 5545 shape (CRLF, 75-octet folding, escaping), stable UIDs, confirmed
// items only, no alarms, and a token that opens exactly one live aircraft.

const TODAY = "2026-11-18";
const NOW = new Date("2026-11-18T12:00:00Z");
const item = (kind: string, o: Record<string, unknown> = {}) => ({
  id: `mx-${kind}`, kind, label: kind, regulatory: kind !== "oil_change", interval_months: null, interval_hours: null,
  last_done_date: null, last_done_hours: null, ...o,
});
const weekly = Array.from({ length: 12 }, (_, i) => ({
  id: `hr-${i}`, reading_date: new Date(Date.parse("2026-08-26T00:00:00Z") + i * 7 * 864e5).toISOString().slice(0, 10),
  tach: Math.round((2130 + i * 3) * 10) / 10, hobbs: null, source: "manual",
}));
const base: DueInput = {
  aircraft: { id: "ac-1", tail_number: "N734DM" },
  logbook: [{ id: "lb", type: "airframe" }],
  page: [{ id: "p-annual", logbook_id: "lb", page_sequence: 41 }],
  maintenance_item: [
    item("annual", { interval_months: 12, last_done_date: "2026-03-03", last_done_hours: 2100 }),
    item("oil_change", { meter: "tach", interval_hours: 50, interval_months: 4, last_done_date: "2026-10-20", last_done_hours: 2130 }),
    // Its only completion is an entry read by AI and not confirmed: nothing on record counts, so no date.
    item("elt_battery", { interval_months: 24 }),
  ],
  item_completion: [
    { id: "c-annual", maintenance_item_id: "mx-annual", ad_compliance_id: null, log_entry_id: "e-annual", done_date: "2026-03-03", done_hours: 2100 },
    { id: "c-elt", maintenance_item_id: "mx-elt_battery", ad_compliance_id: null, log_entry_id: "ai-elt", done_date: "2026-06-01", done_hours: null },
  ],
  log_entry: [
    { id: "e-annual", logbook_id: "lb", page_id: "p-annual", entry_date: "2026-03-03", trust: "signed", signature_name: "Pat Mechanic" },
    { id: "ai-elt", logbook_id: "lb", entry_date: "2026-06-01", trust: "ai_read" },
  ],
  hours_reading: weekly,
};
/** The same aircraft after a batch read by AI: a newer annual and higher meters, none confirmed. */
const withUnconfirmed: DueInput = {
  ...base,
  log_entry: [...base.log_entry!, { id: "ai-2", logbook_id: "lb", page_id: "p-annual", entry_date: "2026-11-16", tach: 2290, trust: "ai_read" }],
  item_completion: [...base.item_completion!, { id: "c-ai", maintenance_item_id: "mx-annual", ad_compliance_id: null, log_entry_id: "ai-2", done_date: "2026-11-16", done_hours: 2290 }],
};
const items = computeStatus(base, TODAY).items;
const ics = buildIcs({ aircraftId: "ac-1", tail: "N734DM", items, now: NOW });
const events = (s: string) => s.split("BEGIN:VEVENT").slice(1);
const unfold = (s: string) => s.replace(/\r\n /g, "");

test("the feed is RFC 5545 text: CRLF only, every line at most 75 octets, calendar wrapper", () => {
  assert.ok(ics.endsWith("\r\n"));
  assert.doesNotMatch(ics.replace(/\r\n/g, ""), /[\r\n]/, "no bare CR or LF");
  for (const line of ics.split("\r\n")) assert.ok(Buffer.byteLength(line, "utf8") <= 75, `too long: ${line}`);
  assert.match(ics, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\nPRODID:-\/\/MyTailLog\/\/Due items\/\/EN\r\n/);
  assert.match(ics, /END:VCALENDAR\r\n$/);
  for (const e of events(ics)) {
    for (const prop of ["UID:", "DTSTAMP:20261118T120000Z", "DTSTART;VALUE=DATE:", "DTEND;VALUE=DATE:", "SUMMARY:"])
      assert.ok(e.includes(prop), `event missing ${prop}`);
  }
});

test("folding splits at 75 octets without breaking a UTF-8 character, and unfolds to the original", () => {
  const long = `DESCRIPTION:${"Ü".repeat(60)}${"a".repeat(80)}`;
  const folded = foldLine(long);
  for (const l of folded.split("\r\n")) assert.ok(Buffer.byteLength(l, "utf8") <= 75);
  assert.ok(folded.split("\r\n").slice(1).every((l) => l.startsWith(" ")));
  assert.equal(folded.replace(/\r\n /g, ""), long);
  assert.equal(foldLine("SHORT:x"), "SHORT:x");
});

test("text values escape backslash, semicolon, comma and newlines", () => {
  assert.equal(icsText("a\\b;c,d\ne"), "a\\\\b\\;c\\,d\\ne");
});

test("dated, confirmed items become all-day events with no alarms; no-record items are left out", () => {
  const e = events(ics);
  assert.equal(e.length, feedItems(items).length);
  assert.equal(e.length, 2, "annual and oil change");
  const annual = unfold(e.find((x) => x.includes("SUMMARY:N734DM: Annual due"))!);
  // The annual runs to the end of the month (14 CFR 91.409): Mar 31, then an all-day event ending the next day.
  assert.match(annual, /DTSTART;VALUE=DATE:20270331\r\nDTEND;VALUE=DATE:20270401/);
  assert.match(annual, /DESCRIPTION:Due Mar 31\\, 2027\.\\nLast done Mar 3\\, 2026\\, Airframe p\. 41\./);
  assert.doesNotMatch(ics, /VALARM|TRIGGER/);
  assert.doesNotMatch(ics, /elt_battery/, "an item whose only completion is unconfirmed has no date");
});

test("no personal detail beyond the tail and item names: the signer is never in the feed", () => {
  assert.doesNotMatch(unfold(ics), /Pat Mechanic/);
});

test("entries read by AI and not confirmed add, move or re-date nothing", () => {
  const after = buildIcs({ aircraftId: "ac-1", tail: "N734DM", items: computeStatus(withUnconfirmed, TODAY).items, now: NOW });
  const dates = (s: string) => events(s).map((e) => [/UID:(.*)/.exec(unfold(e))![1], /DTSTART;VALUE=DATE:(\d+)/.exec(e)![1]]);
  assert.deepEqual(dates(after), dates(ics));
  assert.match(unfold(after), /A newer entry read by AI is waiting for review/);
});

test("UIDs are stable: the same item keeps its UID when its due date changes, and differs across aircraft", () => {
  const moved = computeStatus({ ...base, item_completion: [{ ...base.item_completion![0], done_date: "2026-05-01" }, base.item_completion![1]] }, TODAY).items;
  const uid = (s: string) => events(s).map((e) => /UID:(.*)/.exec(unfold(e))![1].trim()).sort();
  assert.deepEqual(uid(buildIcs({ aircraftId: "ac-1", tail: "N734DM", items: moved, now: NOW })), uid(ics));
  assert.equal(eventUid("ac-1", "mx:mx-annual"), "ac-1-mx-mx-annual@mytaillog.com");
  assert.notEqual(eventUid("ac-2", "mx:mx-annual"), eventUid("ac-1", "mx:mx-annual"));
});

test("tokens are 32 random bytes in base64url, stored only as a sha256 hex digest", () => {
  const t = newFeedToken();
  assert.ok(isFeedToken(t));
  assert.notEqual(newFeedToken(), t);
  assert.match(hashFeedToken(t), /^[0-9a-f]{64}$/);
  assert.ok(!isFeedToken("short"));
  assert.match(feedUrl(t), new RegExp(`/api/calendar/${t}\\.ics$`));
  assert.match(feedUrl(t, { webcal: true }), /^webcal:\/\//);
});

// --- serving ---------------------------------------------------------------------

const tokenA = newFeedToken();
const tokenB = newFeedToken();
const tokenRevoked = newFeedToken();
const rows: FeedRow[] = [
  { id: "f-a", aircraft_id: "ac-1", created_by: "owner-1", token_hash: hashFeedToken(tokenA), revoked_at: null },
  { id: "f-b", aircraft_id: "ac-2", created_by: "owner-2", token_hash: hashFeedToken(tokenB), revoked_at: null },
  { id: "f-r", aircraft_id: "ac-1", created_by: "owner-1", token_hash: hashFeedToken(tokenRevoked), revoked_at: "2026-11-01T00:00:00Z" },
];
const otherItems: DueItem[] = computeStatus({ ...base, aircraft: { id: "ac-2", tail_number: "N55XY" } }, TODAY).items
  .map((i) => ({ ...i, label: `Other ${i.label}` }));
let visitor = 0;
const deps = (over: Partial<FeedDeps> = {}): FeedDeps => ({
  findByHash: async (hash) => rows.find((r) => r.token_hash === hash) ?? null,
  loadAircraft: async (id) =>
    id === "ac-1" ? { tail: "N734DM", ownerId: "owner-1", items } : id === "ac-2" ? { tail: "N55XY", ownerId: "owner-2", items: otherItems } : null,
  now: NOW,
  ...over,
});
const get = (token: string, d = deps()) => serveFeed(token, `visitor-${visitor++}`, d);

test("a live token serves text/calendar, never cached, for its own aircraft only", async () => {
  const res = await get(`${tokenA}.ics`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/calendar; charset=utf-8");
  assert.match(res.headers.get("cache-control")!, /no-store/);
  const body = await res.text();
  assert.match(body, /X-WR-CALNAME:N734DM due items/);
  assert.doesNotMatch(body, /N55XY|Other /, "aircraft B's items never appear in A's feed");
  const b = await (await get(tokenB)).text();
  assert.match(b, /N55XY/);
  assert.doesNotMatch(b, /N734DM/);
});

test("another aircraft's token can't read this one, and a forged hash row is refused", async () => {
  const loaded: string[] = [];
  await get(tokenB, deps({ loadAircraft: async (id) => (loaded.push(id), null) }));
  assert.deepEqual(loaded, ["ac-2"], "the aircraft comes from the token's own row, never the request");
  // A lookup that returns a row for a different hash (any bug upstream) is still refused.
  const res = await get(tokenA, deps({ findByHash: async () => rows[1] }));
  assert.equal(res.status, 404);
});

test("revoked, unknown, malformed and orphaned tokens all get the same 404", async () => {
  for (const t of [tokenRevoked, newFeedToken(), "not-a-token", `${tokenA}x`]) {
    const res = await get(t);
    assert.equal(res.status, 404, t);
    assert.equal(await res.text(), "Not found\n");
    assert.match(res.headers.get("cache-control")!, /no-store/);
  }
  // The aircraft changed hands: the old owner's feed stops even if its row was left live.
  const sold = await get(tokenA, deps({ loadAircraft: async () => ({ tail: "N734DM", ownerId: "buyer", items }) }));
  assert.equal(sold.status, 404);
  const gone = await get(tokenA, deps({ loadAircraft: async () => null }));
  assert.equal(gone.status, 404);
});

test("malformed tokens never reach the database", async () => {
  let looked = 0;
  await get("../../etc/passwd", deps({ findByHash: async () => (looked++, null) }));
  assert.equal(looked, 0);
});

test("requests are rate limited per visitor", async () => {
  const key = "visitor-flood";
  let last: Response | null = null;
  for (let i = 0; i < 61; i++) last = await serveFeed(tokenA, key, deps());
  assert.equal(last!.status, 429);
  assert.ok(Number(last!.headers.get("retry-after")) >= 1);
});

// --- a real iCalendar parser ------------------------------------------------------

test("a real iCalendar parser (ical.js) reads the feed: calendar, all-day events, stable UIDs, no alarms", () => {
  const cal = new ICAL.Component(ICAL.parse(ics));
  assert.equal(cal.name, "vcalendar");
  assert.equal(cal.getFirstPropertyValue("version"), "2.0");
  assert.equal(cal.getFirstPropertyValue("x-wr-calname"), "N734DM due items");
  const vevents = cal.getAllSubcomponents("vevent");
  assert.equal(vevents.length, 2);
  for (const v of vevents) {
    const ev = new ICAL.Event(v);
    assert.match(ev.uid, /^ac-1-mx-mx-[a-z-]+@mytaillog\.com$/);
    assert.equal(ev.startDate.isDate, true, "all-day");
    assert.equal(ev.endDate.toUnixTime() - ev.startDate.toUnixTime(), 86_400, "one day long");
    assert.equal(v.getAllSubcomponents("valarm").length, 0);
  }
  const parsed = vevents.map((v) => new ICAL.Event(v));
  const annual = parsed.find((e) => e.summary === "N734DM: Annual due")!;
  assert.equal(annual.startDate.toString(), "2027-03-31");
  assert.ok(annual.description.startsWith("Due Mar 31, 2027.\nLast done Mar 3, 2026, Airframe p. 41.\n"), annual.description);
  // Hours-based items read "due in about N h", and the description says the date is a projection.
  const oil = parsed.find((e) => e !== annual)!;
  assert.match(oil.summary, /^N734DM: .+ due in about \d[\d,]*\.\d h$/);
  assert.match(oil.description, /The date is projected from your recent flying\./);
});

test("ical.js round-trips escaped and folded text exactly", () => {
  const label = `Pitot, static; and "transponder" \ check — ${"Ü".repeat(40)}`;
  const odd = computeStatus({
    ...base,
    maintenance_item: [item("custom_inspection", { id: "mx-annual", label, interval_months: 12, last_done_date: "2026-03-03", last_done_hours: 2100 })],
    item_completion: [base.item_completion![0]],
  }, TODAY).items;
  const text = buildIcs({ aircraftId: "ac-1", tail: "N734DM", items: odd, now: NOW });
  for (const line of text.split("\r\n")) assert.ok(Buffer.byteLength(line, "utf8") <= 75);
  const ev = new ICAL.Event(new ICAL.Component(ICAL.parse(text)).getFirstSubcomponent("vevent")!);
  assert.equal(ev.summary, `N734DM: ${label} due`);
});

test("the feed token the database makes (0150) has the shape the route accepts, and the same sha256", () => {
  // 0150 rotate_calendar_feed: base64url(sha256(three gen_random_uuid() values)) without padding, and the stored
  // hash is encode(sha256(convert_to(token, 'UTF8')), 'hex'). The same steps here, then the route's checks.
  const uuidHex = () => crypto.randomUUID().replace(/-/g, "");
  const raw = createHash("sha256").update(Buffer.from(uuidHex() + uuidHex() + uuidHex(), "hex")).digest("base64");
  const token = raw.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  assert.ok(isFeedToken(token), token);
  assert.equal(hashFeedToken(token), createHash("sha256").update(Buffer.from(token, "utf8")).digest("hex"));
  const sql = readFileSync(new URL("../../../supabase/migrations/0150_calendar_feed.sql", import.meta.url), "utf8");
  assert.match(sql, /create function rotate_calendar_feed\(p_aircraft uuid\) returns jsonb/);
  assert.match(sql, /'token', token\)/);
  assert.doesNotMatch(sql, /p_token_hash/, "callers no longer choose the token");
  // The Share action takes the token from the database, and sends no hash of its own.
  const action = readFileSync(new URL("../src/app/(v2)/v2/aircraft/[id]/share/calendarActions.ts", import.meta.url), "utf8");
  assert.match(action, /rpc\("rotate_calendar_feed", \{ p_aircraft: aircraftId \}\)/);
  assert.doesNotMatch(action, /newFeedToken|p_token_hash/);
});
