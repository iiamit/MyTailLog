// GRO-12: a phone sends the campaign of the store link it was installed from (Play's install referrer) once after
// sign-up. It lands on profile.signup_source like the web's first-touch tags: brand-new accounts only, first touch
// wins, and Play's organic tag is not a campaign.
import "./helpers/route-harness";
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { USERS, buildWorld } from "./helpers/authz-world";
import type { FakeSupabase } from "./helpers/fake-supabase";
import { sourceFromStore } from "../src/lib/signupSource";
import { POST } from "../src/app/api/growth/install-source/route";

describe("sourceFromStore", () => {
  const now = new Date("2026-11-29T12:00:00Z");
  test("a Play campaign keeps its utm tags and names the store as the landing", () => {
    assert.deepEqual(sourceFromStore({ store: "play", utm_source: "reddit", utm_medium: "social", utm_campaign: "launch-2-0" }, now), {
      landing: "play-store", at: now.toISOString(), utm_source: "reddit", utm_medium: "social", utm_campaign: "launch-2-0",
    });
  });
  test("Play's organic tag, a missing source and unknown stores record nothing", () => {
    assert.equal(sourceFromStore({ store: "play", utm_source: "google-play", utm_medium: "organic" }, now), null);
    assert.equal(sourceFromStore({ store: "play", utm_source: "google-play" }, now), null);
    assert.equal(sourceFromStore({ store: "play", utm_campaign: "x" }, now), null);
    assert.equal(sourceFromStore({ store: "galaxy", utm_source: "x" }, now), null);
    assert.equal(sourceFromStore({ store: "app_store", utm_source: "x" }, now), null);
    assert.equal(sourceFromStore({ store: "__proto__", utm_source: "x" }, now), null);
    assert.equal(sourceFromStore(null, now), null);
  });
  test("values are cleaned like the web's tags", () => {
    const s = sourceFromStore({ store: "play", utm_source: "x".repeat(80), utm_campaign: "<script>" }, now)!;
    assert.equal(s.utm_source, "x".repeat(64));
    assert.equal(s.utm_campaign, undefined);
  });
});

describe("POST /api/growth/install-source", () => {
  let db: FakeSupabase;
  const fresh = { ...USERS.owner, createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() };
  beforeEach(() => {
    db = buildWorld();
    db.install();
  });
  afterEach(() => db.uninstall());

  const send = (body: unknown, user = fresh) => {
    db.users = db.users.map((u) => (u.id === user.id ? user : u));
    return POST(new NextRequest("http://localhost:3000/api/growth/install-source", {
      method: "POST",
      headers: { authorization: `Bearer ${user.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
  };
  const source = () => (db.tables.profile ?? []).find((r) => r.id === USERS.owner.id)?.signup_source ?? null;
  const campaign = { store: "play", utm_source: "aso", utm_medium: "store", utm_campaign: "launch" };

  test("a new account's Play campaign is saved as its signup source", async () => {
    assert.equal((await send(campaign)).status, 204);
    assert.deepEqual({ ...(source() as object), at: undefined }, { landing: "play-store", utm_source: "aso", utm_medium: "store", utm_campaign: "launch", at: undefined });
  });

  test("first touch wins: a second send does not replace the first", async () => {
    await send(campaign);
    assert.equal((await send({ ...campaign, utm_source: "other" })).status, 204);
    assert.equal((source() as { utm_source: string }).utm_source, "aso");
  });

  test("a web first-touch source already on the profile is kept", async () => {
    const row = (db.tables.profile ?? []).find((r) => r.id === USERS.owner.id)!;
    row.signup_source = { landing: "/", utm_source: "reddit", at: "2026-11-29T00:00:00Z" };
    assert.equal((await send(campaign)).status, 204);
    assert.equal((source() as { utm_source: string }).utm_source, "reddit");
  });

  test("an account older than a day is never attributed (an existing owner on a new phone)", async () => {
    assert.equal((await send(campaign, { ...USERS.owner, createdAt: "2025-01-01T00:00:00Z" })).status, 204);
    assert.equal(source(), null);
  });

  test("organic installs record nothing, signed-out calls are refused and a body without a store is a 400", async () => {
    assert.equal((await send({ store: "play", utm_source: "google-play", utm_medium: "organic" })).status, 204);
    assert.equal(source(), null);
    assert.equal((await send({ utm_source: "aso" })).status, 400);
    const anon = await POST(new NextRequest("http://localhost:3000/api/growth/install-source", { method: "POST", body: JSON.stringify(campaign) }));
    assert.equal(anon.status, 401);
    assert.equal(source(), null);
  });
});
