import "./helpers/route-harness";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { FakeSupabase } from "./helpers/fake-supabase";
import { createServiceClient } from "../src/lib/supabase/service";
import { decryptLinkToken } from "../src/lib/crypto";
import { assignSampleOwner, ensureSampleRoom, isSampleRoom, sampleRoomPath, RENEW_BEFORE_DAYS, SAMPLE_LABEL, SAMPLE_SETTING } from "../src/lib/sampleRoom";
import { GET as sampleRoute } from "../src/app/(v1)/sample-room/route";

// GRO-06: the public sample record room for N734DM. The daily cron keeps one live buyer's room on the configured
// aircraft, renewing it before D18's 180-day limit; /sample-room redirects anonymous visitors to it.
const AC = "a7340000-0000-4000-8000-000000000001";
const SYSTEM = "5a000000-0000-4000-8000-00000000000a";
const DAY = 86_400_000;
const NOW = new Date("2026-11-29T12:00:00Z");

const fake = new FakeSupabase();
const saved: Record<string, string | undefined> = {};
before(() => {
  saved.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY;
  process.env.ENCRYPTION_KEY = "sample-room-test-encryption-key-0123456789";
  fake.install();
});
after(() => {
  fake.uninstall();
  if (saved.ENCRYPTION_KEY === undefined) delete process.env.ENCRYPTION_KEY;
  else process.env.ENCRYPTION_KEY = saved.ENCRYPTION_KEY;
});
beforeEach(() => {
  fake.tables = {
    app_setting: [{ key: SAMPLE_SETTING, value: AC }],
    aircraft: [{ id: AC, owner_id: SYSTEM, tail_number: "N734DM", is_demo: true }],
    logbook: [{ id: "b1", aircraft_id: AC }, { id: "b2", aircraft_id: AC }],
    record_room: [],
  };
});

const rooms = () => (fake.tables.record_room ?? []).filter((r) => r.label === SAMPLE_LABEL);

test("assigning the sample to the system keeps its previous owner as a viewer before ownership changes", async () => {
  fake.tables.aircraft[0].owner_id = "previous-owner";
  fake.tables.profile = [{ id: "previous-owner", email: "Owner@Example.com" }];
  fake.writes = [];
  await assignSampleOwner(createServiceClient(), { id: AC, owner_id: "previous-owner" }, SYSTEM);
  assert.equal(fake.tables.aircraft[0].owner_id, SYSTEM);
  assert.deepEqual(fake.tables.aircraft_share.map(({ id: _id, ...share }) => share), [{
    aircraft_id: AC, invited_email: "owner@example.com", role: "viewer", invited_by: SYSTEM,
  }]);
  assert.deepEqual(fake.writes.map((w) => w.table), ["aircraft_share", "aircraft"]);
});

test("assigning the sample preserves an existing editor grant and leaves other people's grants alone", async () => {
  fake.tables.aircraft[0].owner_id = "previous-owner";
  fake.tables.profile = [{ id: "previous-owner", email: "owner@example.com" }];
  const grants = [{ aircraft_id: AC, invited_email: "owner@example.com", role: "editor", invited_by: "previous-owner" },
    { aircraft_id: AC, invited_email: "other@example.com", role: "viewer", invited_by: "previous-owner" }];
  fake.tables.aircraft_share = structuredClone(grants);
  await assignSampleOwner(createServiceClient(), { id: AC, owner_id: "previous-owner" }, SYSTEM);
  assert.deepEqual(fake.tables.aircraft_share, grants);
});

test("assigning the sample fails closed if its previous owner's email or viewer grant cannot be saved", async () => {
  fake.tables.aircraft[0].owner_id = "previous-owner";
  await assert.rejects(assignSampleOwner(createServiceClient(), { id: AC, owner_id: "previous-owner" }, SYSTEM), /owner's email/);
  assert.equal(fake.tables.aircraft[0].owner_id, "previous-owner");
  fake.tables.profile = [{ id: "previous-owner", email: "owner@example.com" }];
  const fetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input, init) => String(input).includes("/rest/v1/aircraft_share")
      ? new Response('{"message":"grant unavailable"}', { status: 403, headers: { "Content-Type": "application/json" } })
      : fetch(input, init);
    await assert.rejects(assignSampleOwner(createServiceClient(), { id: AC, owner_id: "previous-owner" }, SYSTEM), /grant unavailable/);
    assert.equal(fake.tables.aircraft[0].owner_id, "previous-owner");
  } finally {
    globalThis.fetch = fetch;
  }
});

test("no setting: nothing is made and the link falls back to the tour", async () => {
  fake.tables.app_setting = [];
  assert.deepEqual(await ensureSampleRoom(createServiceClient(), NOW), { status: "unconfigured" });
  assert.equal(rooms().length, 0);
  const res = await sampleRoute(new Request("http://localhost:3000/sample-room"));
  assert.equal(res.status, 307);
  assert.equal(res.headers.get("location"), "http://localhost:3000/demo");
});

test("the first run makes a 180-day buyer's room with every logbook and no documents, owned by the system account", async () => {
  const r = await ensureSampleRoom(createServiceClient(), NOW);
  assert.equal(r.status, "created");
  const [room] = rooms();
  assert.equal(room.aircraft_id, AC);
  assert.equal(room.created_by, SYSTEM);
  assert.equal(room.audience, "buyer");
  assert.deepEqual(room.logbook_ids, ["b1", "b2"]);
  assert.deepEqual(room.document_ids, []);
  assert.equal(room.include_scans, true);
  assert.equal(Date.parse(String(room.expires_at)) - NOW.getTime(), 180 * DAY, "within D18's limit");
  // Only the hash and the ciphertext are stored; the link is rebuilt from the ciphertext.
  const token = decryptLinkToken(String(room.token_enc))!;
  assert.equal(room.token_hash, createHash("sha256").update(token).digest("hex"));
  assert.equal(await sampleRoomPath(createServiceClient(), NOW), `/r/${token}`);

  // Anonymous visitors are sent to it, uncached.
  const res = await sampleRoute(new Request("http://localhost:3000/sample-room"));
  assert.equal(res.status, 307);
  assert.equal(res.headers.get("location"), `http://localhost:3000/r/${token}`);
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("a room with more than 30 days left is kept; one nearer its end is replaced and the old link revoked", async () => {
  const svc = createServiceClient();
  await ensureSampleRoom(svc, NOW);
  const first = rooms()[0];
  // 100 days on: 80 left, kept.
  assert.equal((await ensureSampleRoom(svc, new Date(NOW.getTime() + 100 * DAY))).status, "ok");
  assert.equal(rooms().length, 1);
  // 151 days on: 29 left, renewed.
  const later = new Date(NOW.getTime() + (180 - RENEW_BEFORE_DAYS + 1) * DAY);
  const r = await ensureSampleRoom(svc, later);
  assert.equal(r.status, "created");
  assert.equal(r.status === "created" && r.revoked, 1);
  assert.equal(rooms().length, 2);
  assert.ok(first.revoked_at, "the old link is revoked once the new one exists");
  const live = rooms().find((x) => !x.revoked_at)!;
  assert.equal(Date.parse(String(live.expires_at)) - later.getTime(), 180 * DAY);
  assert.equal(await sampleRoomPath(svc, later), `/r/${decryptLinkToken(String(live.token_enc))}`);
});

test("an expired room is replaced, and a missing aircraft is reported rather than invented", async () => {
  const svc = createServiceClient();
  await ensureSampleRoom(svc, NOW);
  const gone = new Date(NOW.getTime() + 200 * DAY);
  assert.equal(await sampleRoomPath(svc, gone), null, "an expired room is not linked");
  assert.equal((await ensureSampleRoom(svc, gone)).status, "created");
  fake.tables.aircraft = [];
  assert.deepEqual(await ensureSampleRoom(svc, gone), { status: "missing_aircraft", aircraftId: AC });
});

test("only a room with the sample label on the configured aircraft is the sample room", async () => {
  const svc = createServiceClient();
  assert.equal(await isSampleRoom(svc, { label: SAMPLE_LABEL, aircraft_id: AC }), true);
  assert.equal(await isSampleRoom(svc, { label: SAMPLE_LABEL, aircraft_id: "b0000000-0000-4000-8000-000000000001" }), false,
    "an owner who types the label on their own aircraft does not get the sample treatment");
  assert.equal(await isSampleRoom(svc, { label: "Buyer", aircraft_id: AC }), false);
});


test("sample redirect stays on the configured public site behind Cloud Run", async () => {
  const prior = process.env.NEXT_PUBLIC_SITE_URL;
  process.env.NEXT_PUBLIC_SITE_URL = "https://mfb-test.mytaillog.com";
  try {
    fake.tables.app_setting = [];
    const res = await sampleRoute(new Request("http://0.0.0.0:8080/sample-room"));
    assert.equal(res.headers.get("location"), "https://mfb-test.mytaillog.com/demo");
  } finally {
    if (prior === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = prior;
  }
});
