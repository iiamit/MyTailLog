import "./helpers/route-harness";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { FakeSupabase } from "./helpers/fake-supabase";
import { createServiceClient } from "../src/lib/supabase/service";
import { insertRoomViewOnce, roomOpens } from "../src/lib/recordRoom";
import { LINK_VIEW_SESSION_MS, logLinkView } from "../src/lib/mechanicLink";

// PEN-04 (security review F6): public-link views are written once per session and section, so reloads and a flood
// from one browser can't grow the view tables or inflate the owner's opens.
const ROOM = "11111111-0000-4000-8000-000000000001";
const LINK = "22222222-0000-4000-8000-000000000002";
const fake = new FakeSupabase();
before(() => fake.install());
after(() => fake.uninstall());
beforeEach(() => {
  fake.tables = { record_room_view: [], mechanic_link_view: [] };
});

const roomRow = (session: string, section: string | null) => ({
  room_id: ROOM, path: `/${section ?? ""}`, ip_hash: "h1", user_agent: "ua", session_key: session, section,
});

test("a record room view is written once per session and section", async () => {
  const db = createServiceClient();
  for (let i = 0; i < 25; i++) await insertRoomViewOnce(db, roomRow("s1", "summary"));
  assert.equal(await insertRoomViewOnce(db, roomRow("s1", "logbook:b1")), true, "a new section is a new row");
  assert.equal(await insertRoomViewOnce(db, roomRow("s1", null)), true, "the room's front page counts once too");
  assert.equal(await insertRoomViewOnce(db, roomRow("s1", null)), false);
  assert.equal(await insertRoomViewOnce(db, roomRow("s2", "summary")), true, "another session is another row");
  const rows = fake.tables.record_room_view;
  assert.equal(rows.length, 4);
  // The owner's opens are what they were: two sessions, the sections each one saw.
  const opens = roomOpens(rows.map((r, i) => ({ session_key: r.session_key as string, section: r.section as string | null, created_at: `2026-11-29T12:00:0${i}Z` })));
  assert.equal(opens.length, 2);
  assert.deepEqual(opens.find((o) => o.sections.includes("logbook:b1"))?.sections, ["summary", "logbook:b1"]);
});

test("a mechanic link open is counted once per browser per 30 minutes", async () => {
  const db = createServiceClient();
  const t0 = new Date();
  assert.equal(await logLinkView(db, LINK, "h1", "ua", t0), true);
  for (let i = 0; i < 25; i++) assert.equal(await logLinkView(db, LINK, "h1", "ua", t0), false);
  assert.equal(await logLinkView(db, LINK, "h1", "other-browser", t0), true, "another user agent is another visit");
  assert.equal(await logLinkView(db, LINK, "h2", "ua", t0), true, "another visitor is another visit");
  assert.equal(await logLinkView(db, LINK, null, null, t0), true);
  assert.equal(await logLinkView(db, LINK, null, null, t0), false, "unknown visitors are folded the same way");
  assert.equal(fake.tables.mechanic_link_view.length, 4);
  // Past the window, the same browser counts again.
  const later = new Date(t0.getTime() + LINK_VIEW_SESSION_MS + 60_000);
  assert.equal(await logLinkView(db, LINK, "h1", "ua", later), true);
});
