// WEB-23 follow-up: the record room's document title ("{tail}, records shared by {owner}", 03 §16) is built by
// generateMetadata, which runs before the page. It must sit behind the same rate limit as the page, or a visitor past
// the limit still reads the tail and owner name, and valid and invalid tokens can be told apart without any limit.
import "./helpers/route-harness";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { FakeSupabase } from "./helpers/fake-supabase";
import { hashRoomToken, roomRateLimited, ROOM_VIEW_RATE } from "../src/lib/recordRoom";
import { generateMetadata } from "../src/app/(v1)/r/[token]/page";

const A = "a7000000-0000-4000-8000-000000000001";
const OWNER = "00000000-0000-4000-8000-0000000000a7";
const TOKEN = "roomtitle".padEnd(43, "x");
const GENERIC = "Shared aircraft records · MyTailLog";

let db: FakeSupabase;
before(() => {
  db = new FakeSupabase();
  db.insert("aircraft", { id: A, owner_id: OWNER, tail_number: "N7TL" });
  db.insert("profile", { id: OWNER, full_name: "Pat Owner" });
  db.insert("record_room", {
    id: "room-title", aircraft_id: A, label: "Buyer", audience: "buyer", cover: "map", map_window: "whole_life",
    created_at: "2026-11-01T00:00:00Z", include_summary: false, include_dossier: false, include_scans: true,
    include_squawks: false, include_reporters: false, include_gaps_note: true, expires_at: "2099-01-01T00:00:00Z",
    revoked_at: null, created_by: OWNER, token_enc: "v1:x", logbook_ids: [], document_ids: [],
    token_hash: hashRoomToken(TOKEN),
  });
  db.install();
});
after(() => db.uninstall());

const title = async (token: string) => {
  const meta = await generateMetadata({ params: Promise.resolve({ token }) });
  return (meta.title as { absolute: string }).absolute;
};

test("a live room's title names the tail and the owner; an unknown token gets the generic title", async () => {
  assert.equal(await title(TOKEN), "N7TL, records shared by Pat Owner");
  assert.equal(await title("nope".padEnd(43, "x")), GENERIC);
});

test("past the room's rate limit the title is generic, even for a live token", async () => {
  // The harness's headers() carries no X-Forwarded-For, so every request here is the same unknown visitor.
  for (let i = 0; i <= ROOM_VIEW_RATE; i++) await roomRateLimited({ ip: null, userAgent: null });
  assert.equal(await title(TOKEN), GENERIC);
});
