// TST-04: the record-room and mechanic-link boundary. A recipient has no account, so /r/* and /m/* read through the
// service client and lib/recordRoom.ts, lib/mechanicLink.ts and the page code are the only authorization. These tests
// run the real route handlers and pages against a fake Supabase (helpers/fake-supabase.ts, service role, no RLS) and
// try every way past that boundary: another aircraft's ids planted in a room or link (a direct PostgREST write can put
// any uuid in logbook_ids, document_ids or squawk_ids), unselected records, expired, revoked and transferred links,
// each include_* flag, unconfirmed entries and the search box.
import "./helpers/route-harness";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { FakeSupabase, type Row } from "./helpers/fake-supabase";
import { setCookies } from "./helpers/route-harness";
import { hashRoomToken, openRoom, roomEntries, roomEntriesByIds, roomEntryCounts, type Room } from "../src/lib/recordRoom";
import { hashLinkToken, openLink } from "../src/lib/mechanicLink";
import { createServiceClient } from "../src/lib/supabase/service";
import { GET as roomPageRoute } from "../src/app/(v1)/r/[token]/page/[pageId]/route";
import { GET as roomDocRoute } from "../src/app/(v1)/r/[token]/doc/[docId]/route";
import { GET as roomSummaryRoute } from "../src/app/(v1)/r/[token]/summary/route";
import { GET as roomDossierRoute } from "../src/app/(v1)/r/[token]/dossier/route";
import { GET as linkPhotoRoute } from "../src/app/(v1)/m/[token]/photo/[photoId]/route";
import MechanicLinkPage from "../src/app/(v1)/m/[token]/page";

const A = "a1000000-0000-4000-8000-000000000001"; // the owner's aircraft
const B = "b1000000-0000-4000-8000-000000000001"; // someone else's
const OWNER = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000b1";
const id = (p: "a" | "b", n: number) => `${p}1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LB_AIR = id("a", 10), LB_ENG = id("a", 11), LB_B = id("b", 10);
const P_AIR = id("a", 20), P_ENG = id("a", 21), P_B = id("b", 20);
const D_PICKED = id("a", 30), D_OTHER = id("a", 31), D_SVG = id("a", 32), D_B = id("b", 30);
const SQ_1 = id("a", 40), SQ_2 = id("a", 41), SQ_B = id("b", 40);
const PH_1 = id("a", 50), PH_2 = id("a", 51), PH_B = id("b", 50);
const VISIT = id("a", 60), VISIT_B = id("b", 60);
const E_CONF = id("a", 70), E_UNCONF = id("a", 71), E_REPLACED = id("a", 72), E_ENG = id("a", 73), E_B = id("b", 70);
const E_BRAKE_OK = id("a", 75), E_BRAKE_UNCONF = id("a", 74), E_BRAKE_B = id("b", 71);

const SECRET_B = "SECRET-OF-AIRCRAFT-B";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
const PDF = new TextEncoder().encode("%PDF-1.4\n%%EOF\n");
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.domain)</script></svg>');

// 43-character base64url room tokens and 22-character base62 link tokens, one per case.
const roomToken = (name: string) => name.padEnd(43, "x");
const linkToken = (name: string) => name.padEnd(22, "0");
const FUTURE = "2099-01-01T00:00:00Z";
const PAST = "2020-01-01T00:00:00Z";

const ROOM_BASE = {
  aircraft_id: A, label: "Buyer", audience: "buyer", cover: "map", map_window: "whole_life", created_at: "2026-11-01T00:00:00Z",
  include_summary: false, include_dossier: false, include_scans: true, include_squawks: false, include_reporters: false,
  include_gaps_note: true, expires_at: FUTURE, revoked_at: null, created_by: OWNER, token_enc: "v1:x",
  // The airframe book, and B's book and document planted in the arrays, as a direct PostgREST write could.
  logbook_ids: [LB_AIR, LB_B], document_ids: [D_PICKED, D_SVG, D_B],
};
const ROOMS: Record<string, Row> = {
  live: {},
  expired: { expires_at: PAST },
  revoked: { revoked_at: "2026-11-02T00:00:00Z" },
  // 0076 revoke_rooms_on_transfer stamps revoked_at when the aircraft changes owner (asserted in checks.sql). At the
  // web layer a transferred room is therefore the same row as a revoked one; kept so the case stays named here.
  transferred: { revoked_at: "2026-11-03T00:00:00Z" },
  noscans: { include_scans: false },
  summary: { include_summary: true, include_dossier: false },
  dossier: { include_summary: false, include_dossier: true },
};

const LINK_BASE = {
  aircraft_id: A, kind: "squawk", visit_id: null, recipient_label: "M. Torres", provider_id: null, token_enc: "v1:x",
  include_photos: true, include_reporter: false, expires_at: FUTURE, revoked_at: null, created_by: OWNER, created_at: "2026-11-01T00:00:00Z",
  squawk_ids: [SQ_1, SQ_B], // B's squawk planted in the list
};
const LINKS: Record<string, Row> = {
  live: {},
  expired: { expires_at: PAST },
  revoked: { revoked_at: "2026-11-02T00:00:00Z" },
  // Same as revoked at the web layer: the transfer trigger stamps revoked_at (asserted in checks.sql).
  transferred: { revoked_at: "2026-11-03T00:00:00Z" },
  nophotos: { include_photos: false },
  reporter: { include_reporter: true },
  visit: { kind: "visit", visit_id: VISIT, squawk_ids: [] },
  // A visit link on A naming B's visit (mechanic_link.visit_id is not checked against the aircraft in the database).
  visitb: { kind: "visit", visit_id: VISIT_B, squawk_ids: [] },
};

function world(): FakeSupabase {
  const db = new FakeSupabase();
  db.insert("aircraft",
    { id: A, owner_id: OWNER, tail_number: "N1ROOM", make: "Cessna", model: "172N", year: 1978 },
    { id: B, owner_id: OTHER, tail_number: "N2OTHER", make: SECRET_B, model: "PA-28", year: 1980 });
  db.insert("profile", { id: OWNER, full_name: "D. Owner" }, { id: OTHER, full_name: SECRET_B });
  db.insert("logbook",
    { id: LB_AIR, aircraft_id: A, type: "airframe", title: null, created_at: "2026-01-01" },
    { id: LB_ENG, aircraft_id: A, type: "engine", title: null, created_at: "2026-01-02" },
    { id: LB_B, aircraft_id: B, type: "airframe", title: SECRET_B, created_at: "2026-01-01" });
  db.insert("page",
    { id: P_AIR, aircraft_id: A, logbook_id: LB_AIR, storage_path: `${A}/pages/air.jpg`, thumbnail_path: `${A}/pages/air-t.jpg` },
    { id: P_ENG, aircraft_id: A, logbook_id: LB_ENG, storage_path: `${A}/pages/eng.jpg`, thumbnail_path: null },
    { id: P_B, aircraft_id: B, logbook_id: LB_B, storage_path: `${B}/pages/b.jpg`, thumbnail_path: null });
  db.insert("document",
    { id: D_PICKED, aircraft_id: A, storage_path: `${A}/docs/picked.pdf`, file_name: "Registration.pdf", mime_type: "application/pdf" },
    { id: D_OTHER, aircraft_id: A, storage_path: `${A}/docs/other.pdf`, file_name: "Insurance.pdf", mime_type: "application/pdf" },
    // SEC-03: a stored type the uploader controls, over script bytes.
    { id: D_SVG, aircraft_id: A, storage_path: `${A}/docs/evil.png`, file_name: "evil.svg", mime_type: "image/svg+xml" },
    { id: D_B, aircraft_id: B, storage_path: `${B}/docs/b.pdf`, file_name: `${SECRET_B}.pdf`, mime_type: "application/pdf" });
  const entry = (row: Row): Row => ({ tach: null, hobbs: null, work_performed: null, replaced_by_entry_id: null, authored_superseded_by: null, owner_confirmed: true, entry_kind: "maintenance", ...row });
  db.insert("log_entry",
    entry({ id: E_CONF, aircraft_id: A, logbook_id: LB_AIR, page_id: P_AIR, entry_date: "2025-06-01", description: "Annual inspection, airframe", trust: "confirmed" }),
    entry({ id: E_UNCONF, aircraft_id: A, logbook_id: LB_AIR, page_id: P_AIR, entry_date: "2025-07-01", description: "UNREVIEWED machine reading", trust: "ai_read", owner_confirmed: false }),
    entry({ id: E_REPLACED, aircraft_id: A, logbook_id: LB_AIR, page_id: P_AIR, entry_date: "2025-05-01", description: "REPLACED note", trust: "confirmed", replaced_by_entry_id: E_CONF }),
    entry({ id: E_ENG, aircraft_id: A, logbook_id: LB_ENG, page_id: P_ENG, entry_date: "2025-06-02", description: "Oil change, engine book", trust: "confirmed" }),
    entry({ id: E_B, aircraft_id: B, logbook_id: LB_B, page_id: P_B, entry_date: "2025-06-03", description: `${SECRET_B} entry`, trust: "confirmed" }),
    // Related entries on the mechanic page: a confirmed one about the brake, and bait that is unreviewed or on B.
    entry({ id: E_BRAKE_OK, aircraft_id: A, logbook_id: LB_ENG, page_id: P_ENG, entry_date: "2025-08-02", description: "Left brake soft, bled brakes RELATED-OK", trust: "confirmed" }),
    entry({ id: E_BRAKE_UNCONF, aircraft_id: A, logbook_id: LB_ENG, page_id: P_ENG, entry_date: "2025-08-01", description: "Left brake soft, UNREVIEWED pads replaced", trust: "ai_read", owner_confirmed: false }),
    entry({ id: E_BRAKE_B, aircraft_id: B, logbook_id: LB_B, page_id: P_B, entry_date: "2025-08-01", description: `Left brake soft, ${SECRET_B} pads replaced`, trust: "confirmed" }));
  db.insert("squawk",
    { id: SQ_1, aircraft_id: A, description: "Left brake soft", severity: "medium", status: "open", reported_at: "2026-11-01T10:00:00Z", reporter_name: "R. Pilot" },
    { id: SQ_2, aircraft_id: A, description: "Nav light out", severity: "low", status: "open", reported_at: "2026-11-02T10:00:00Z", reporter_name: "R. Pilot" },
    { id: SQ_B, aircraft_id: B, description: `${SECRET_B} squawk`, severity: "high", status: "open", reported_at: "2026-11-01T10:00:00Z", reporter_name: SECRET_B });
  db.insert("squawk_photo",
    { id: PH_1, aircraft_id: A, squawk_id: SQ_1, storage_path: `${A}/squawks/1.jpg`, thumbnail_path: `${A}/squawks/1-t.jpg`, created_at: "2026-11-01" },
    { id: PH_2, aircraft_id: A, squawk_id: SQ_2, storage_path: `${A}/squawks/2.svg`, thumbnail_path: null, created_at: "2026-11-02" },
    { id: PH_B, aircraft_id: B, squawk_id: SQ_B, storage_path: `${B}/squawks/b.jpg`, thumbnail_path: null, created_at: "2026-11-01" });
  db.insert("planned_visit", { id: VISIT, aircraft_id: A, week_of: "2026-12-07", visit_date: null, airport: "KBED", provider_id: null, status: "planned" });
  db.insert("planned_visit",
    { id: VISIT_B, aircraft_id: B, week_of: "2026-12-07", visit_date: null, airport: SECRET_B, provider_id: null, status: "planned" });
  db.insert("planned_visit_item",
    { id: id("a", 61), aircraft_id: A, visit_id: VISIT, item_key: `squawk:${SQ_2}` },
    { id: id("b", 61), aircraft_id: B, visit_id: VISIT_B, item_key: `squawk:${SQ_B}` });
  for (const [name, over] of Object.entries(ROOMS))
    db.insert("record_room", { ...ROOM_BASE, id: `room-${name}`, token_hash: hashRoomToken(roomToken(name)), ...over });
  for (const [name, over] of Object.entries(LINKS))
    db.insert("mechanic_link", { ...LINK_BASE, id: `link-${name}`, token_hash: hashLinkToken(linkToken(name)), ...over });
  for (const p of [`${A}/pages/air.jpg`, `${A}/pages/air-t.jpg`, `${A}/pages/eng.jpg`, `${B}/pages/b.jpg`, `${A}/squawks/1.jpg`, `${A}/squawks/1-t.jpg`, `${B}/squawks/b.jpg`])
    db.blobs.set(p, JPEG);
  for (const p of [`${A}/docs/picked.pdf`, `${A}/docs/other.pdf`, `${B}/docs/b.pdf`]) db.blobs.set(p, PDF);
  db.blobs.set(`${A}/docs/evil.png`, SVG);
  db.blobs.set(`${A}/squawks/2.svg`, SVG);
  return db;
}

let db: FakeSupabase;
const saved: Record<string, string | undefined> = {};
before(() => {
  for (const k of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SECRET_KEY"]) saved[k] = process.env[k];
  db = world();
  db.install();
  setCookies([]);
});
after(() => {
  db.uninstall();
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});

let visitor = 0;
const req = (path: string) => new Request(`http://localhost:3000${path}`, { headers: { "x-forwarded-for": `198.51.100.${++visitor % 250}` } });
const room = async (name: string) => (await openRoom(roomToken(name)))!;
const page = (name: string, pageId: string, q = "") =>
  roomPageRoute(req(`/r/${roomToken(name)}/page/${pageId}${q}`), { params: Promise.resolve({ token: roomToken(name), pageId }) });
const doc = (name: string, docId: string) =>
  roomDocRoute(req(`/r/${roomToken(name)}/doc/${docId}`), { params: Promise.resolve({ token: roomToken(name), docId }) });
const photo = (name: string, photoId: string, q = "") =>
  linkPhotoRoute(req(`/m/${linkToken(name)}/photo/${photoId}${q}`), { params: Promise.resolve({ token: linkToken(name), photoId }) });
const bytes = async (res: Response) => new Uint8Array(await res.arrayBuffer());

// ---------------------------------------------------------------- record rooms: which links open

test("room links: only a live room opens; expired, revoked, transferred and unknown tokens look the same", async () => {
  assert.equal((await openRoom(roomToken("live")))?.id, "room-live");
  for (const name of ["expired", "revoked", "transferred", "nosuchroom"]) assert.equal(await openRoom(roomToken(name)), null, name);
  for (const name of ["expired", "revoked", "transferred", "nosuchroom"]) {
    assert.equal((await page(name, P_AIR)).status, 404, `${name}: page`);
    assert.equal((await doc(name, D_PICKED)).status, 404, `${name}: document`);
    assert.equal((await roomSummaryRoute(req("/s"), { params: Promise.resolve({ token: roomToken(name) }) })).status, 404, `${name}: summary`);
    assert.equal((await roomDossierRoute(req("/d"), { params: Promise.resolve({ token: roomToken(name) }) })).status, 404, `${name}: dossier`);
  }
});

// ---------------------------------------------------------------- record rooms: scans

test("room scans: a selected book's page is served; another book's page, and B's page planted in the room, are not", async () => {
  const ok = await page("live", P_AIR);
  assert.equal(ok.status, 200);
  assert.deepEqual(await bytes(ok), JPEG);
  assert.equal((await page("live", P_AIR, "?thumb")).status, 200, "thumbnail");
  assert.equal((await page("live", P_ENG)).status, 404, "a book the owner did not select");
  const cross = await page("live", P_B);
  assert.equal(cross.status, 404, "B's page through B's logbook id in A's room");
  assert.equal((await cross.text()).includes("\xff\xd8"), false);
  assert.equal((await page("live", "not-a-page")).status, 404);
});

test("include_scans: off refuses every page, even one from a selected book", async () => {
  assert.equal((await page("noscans", P_AIR)).status, 404);
  assert.equal((await page("noscans", P_AIR, "?thumb")).status, 404);
});

test("room views: opening a page or document logs one view without the token; refusals log nothing", async () => {
  const views = () => (db.tables.record_room_view ?? []).length;
  const n = views();
  await page("live", P_B);
  await doc("live", D_B);
  await page("revoked", P_AIR);
  assert.equal(views(), n, "a refused request recorded a view");
  await page("live", P_AIR, "?thumb");
  assert.equal(views(), n, "thumbnails do not count");
  await page("live", P_AIR);
  assert.equal(views(), n + 1);
  const last = db.tables.record_room_view.at(-1)!;
  assert.equal(last.room_id, "room-live");
  assert.ok(!JSON.stringify(last).includes(roomToken("live")), "the token was stored");
  assert.ok(!JSON.stringify(last).includes("198.51.100."), "the raw IP was stored");
});

// ---------------------------------------------------------------- record rooms: documents and the MIME policy

test("room documents: a picked document is served; an unpicked one, and B's document planted in the room, are not", async () => {
  const ok = await doc("live", D_PICKED);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "application/pdf");
  assert.equal((await doc("live", D_OTHER)).status, 404, "on the aircraft but not picked");
  assert.equal((await doc("live", D_B)).status, 404, "B's document id in A's room");
});

test("room documents: script bytes stored as image/svg+xml download as octet-stream inside a sandbox (SEC-03)", async () => {
  const res = await doc("live", D_SVG);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
  assert.match(res.headers.get("content-disposition") ?? "", /^attachment;/);
  assert.match(res.headers.get("content-security-policy") ?? "", /^sandbox;/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
});

// ---------------------------------------------------------------- record rooms: entries behind the Logbooks tab and the map

test("room entries: only confirmed, current entries of the room's aircraft; B's book in the room yields nothing", async () => {
  const live = await room("live");
  assert.deepEqual((await roomEntries(live, LB_AIR, "")).map((e) => e.id), [E_CONF], "unreviewed and replaced entries are hidden");
  assert.deepEqual(await roomEntries(live, LB_B, ""), [], "B's logbook id planted in the room reads none of B's entries");
  assert.deepEqual(await roomEntries(live, LB_ENG, ""), [], "a book the owner did not select");
  assert.deepEqual(await roomEntryCounts(live), { [LB_AIR]: 1, [LB_B]: 0 });
});

test("room entries by id (map stops): ids from another book, another aircraft or unreviewed are dropped", async () => {
  const live = await room("live");
  const got = await roomEntriesByIds(live, [E_CONF, E_UNCONF, E_REPLACED, E_ENG, E_B]);
  assert.deepEqual(got.map((e) => e.id), [E_CONF]);
  assert.deepEqual(await roomEntriesByIds({ ...live, logbook_ids: [] } as Room, [E_CONF]), []);
});

test("room search: the term can't widen the PostgREST filter to unconfirmed entries or other aircraft", async () => {
  const live = await room("live");
  for (const q of ["%", "x,trust.eq.ai_read,description.ilike.y", "a),aircraft_id.eq." + B + ",(description.ilike.%", "*", "UNREVIEWED"])
    for (const e of await roomEntries(live, LB_AIR, q)) assert.equal(e.id, E_CONF, `search ${JSON.stringify(q)} returned ${e.id}`);
  assert.deepEqual((await roomEntries(live, LB_AIR, "annual")).map((e) => e.id), [E_CONF]);
});

// ---------------------------------------------------------------- record rooms: summary and dossier

test("include_summary and include_dossier: each PDF route answers 404 unless the room includes it", async () => {
  const sum = (name: string) => roomSummaryRoute(req("/s"), { params: Promise.resolve({ token: roomToken(name) }) });
  const dos = (name: string) => roomDossierRoute(req("/d"), { params: Promise.resolve({ token: roomToken(name) }) });
  assert.equal((await sum("live")).status, 404);
  assert.equal((await dos("live")).status, 404);
  assert.equal((await dos("summary")).status, 404, "a summary-only room has no dossier");
  assert.equal((await sum("dossier")).status, 404, "a dossier-only room has no summary");
  // And each answers when the room does include it, so the 404s above are the flag, not a broken route.
  for (const [res, what] of [[await sum("summary"), "summary"], [await dos("dossier"), "dossier"]] as const) {
    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(res.status, 200, `${what} room: ${body.toString("latin1").slice(0, 160)}`);
    assert.match(res.headers.get("content-type") ?? "", /^application\/pdf/, `${what} room`);
    assert.equal(body.subarray(0, 5).toString("latin1"), "%PDF-", `${what} room`);
  }
  // The flag is checked before anything is read or counted, not only by the PDF builder.
  const views = (db.tables.record_room_view ?? []).length;
  await sum("live");
  await dos("summary");
  assert.equal((db.tables.record_room_view ?? []).length, views, "a section the room leaves out was counted as opened");
});

// ---------------------------------------------------------------- mechanic links: photos

test("link tokens: only a live link opens; expired, revoked, transferred and unknown look the same", async () => {
  const svc = createServiceClient();
  assert.equal((await openLink(svc, linkToken("live")))?.id, "link-live");
  for (const name of ["expired", "revoked", "transferred", "nosuchlink"]) {
    assert.equal(await openLink(svc, linkToken(name)), null, name);
    assert.equal((await photo(name, PH_1)).status, 404, `${name}: photo`);
  }
  assert.equal(await openLink(svc, "short"), null, "malformed");
});

test("link photos: a named squawk's photo is served; B's photo through B's squawk id planted in the link is not", async () => {
  const ok = await photo("live", PH_1);
  assert.equal(ok.status, 200);
  assert.deepEqual(await bytes(ok), JPEG);
  assert.equal((await photo("live", PH_1, "?thumb")).status, 200);
  assert.equal((await photo("live", PH_2)).status, 404, "a squawk on the aircraft the link does not name");
  assert.equal((await photo("live", PH_B)).status, 404, "B's photo");
});

test("include_photos: off refuses every photo", async () => {
  assert.equal((await photo("nophotos", PH_1)).status, 404);
});

test("visit links: only photos of squawks riding on the visit", async () => {
  assert.equal((await photo("visit", PH_2)).status, 200);
  assert.equal((await photo("visit", PH_1)).status, 404, "a squawk that is not on the visit");
  assert.equal((await photo("visit", PH_B)).status, 404);
  assert.equal((await photo("visitb", PH_B)).status, 404, "B's photo through B's visit named by A's link");
});

test("link photos: script bytes download as octet-stream inside a sandbox (SEC-03)", async () => {
  const res = await photo("visit", PH_2);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
  assert.match(res.headers.get("content-disposition") ?? "", /^attachment;/);
  assert.match(res.headers.get("content-security-policy") ?? "", /^sandbox;/);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
});

// ---------------------------------------------------------------- mechanic links: the page

// The page is an async server component: await it, then render the (synchronous) tree it returns.
const render = async (name: string) => renderToStaticMarkup(await MechanicLinkPage({ params: Promise.resolve({ token: linkToken(name) }) }));

test("link page: shows the named squawks of this aircraft only, nothing of B's", async () => {
  const html = await render("live");
  assert.match(html, /Left brake soft/);
  assert.doesNotMatch(html, /Nav light out/, "a squawk the link does not name");
  assert.doesNotMatch(html, new RegExp(SECRET_B), "B's squawk, photo or owner");
  assert.ok(!html.includes(PH_B) && !html.includes(PH_2), "photo links outside the link");
  assert.ok(html.includes(`/m/${linkToken("live")}/photo/${PH_1}`), "the named squawk's photo");
  assert.match(html, /RELATED-OK/, "a confirmed related entry is shown");
  assert.doesNotMatch(html, /UNREVIEWED/, "unconfirmed entries never appear as related entries");
});

test("link page: expired, revoked and transferred links show the same ended page with nothing on it", async () => {
  for (const name of ["expired", "revoked", "transferred", "nosuchlink"]) {
    const html = await render(name);
    assert.match(html, /This link has ended/, name);
    assert.doesNotMatch(html, /brake|N1ROOM|D\. Owner/, `${name} leaked the aircraft`);
  }
});

test("include_photos and include_reporter: off hides the photos and who reported the squawk", async () => {
  const live = await render("live");
  assert.doesNotMatch(live, /R\. Pilot/, "include_reporter off shows the reporter");
  assert.match(await render("reporter"), /by R\. Pilot/, "include_reporter on");
  const nophotos = await render("nophotos");
  assert.match(nophotos, /Left brake soft/);
  assert.doesNotMatch(nophotos, /\/photo\//, "include_photos off still links photos");
});

test("visit link page: a link naming another aircraft's visit shows the ended page", async () => {
  const html = await render("visitb");
  assert.match(html, /This link has ended/);
  assert.doesNotMatch(html, new RegExp(SECRET_B));
});

test("visit link page: the visit's squawks only", async () => {
  const html = await render("visit");
  assert.match(html, /Nav light out/);
  assert.doesNotMatch(html, /Left brake soft/);
  assert.doesNotMatch(html, new RegExp(SECRET_B));
});
