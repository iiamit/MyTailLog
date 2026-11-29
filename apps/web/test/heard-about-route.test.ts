// GRO-12 / NAT-02: the "How did you hear about MyTailLog?" answer is first touch. The web asks only while
// profile.heard_about is empty, but the phones ask at their first aircraft, which may come after a web answer. The
// route keeps the first answer, so a later one from any client never replaces the source admin reports.
import "./helpers/route-harness";
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { USERS, buildWorld } from "./helpers/authz-world";
import type { FakeSupabase } from "./helpers/fake-supabase";
import { POST } from "../src/app/api/growth/heard-about/route";

let db: FakeSupabase;
beforeEach(() => {
  db = buildWorld();
  db.install();
});
afterEach(() => db.uninstall());

const answer = (value: string) =>
  POST(new NextRequest("http://localhost:3000/api/growth/heard-about", {
    method: "POST",
    headers: { authorization: `Bearer ${USERS.owner.token}`, origin: "http://localhost:3000", "content-type": "application/json" },
    body: JSON.stringify({ answer: value }),
  }));
const heard = () => (db.tables.profile ?? []).find((r) => r.id === USERS.owner.id)?.heard_about ?? null;

test("the first answer is saved", async () => {
  assert.equal((await answer("reddit")).status, 204);
  assert.equal(heard(), "reddit");
});

test("a second answer, from the web or a phone, does not replace the first", async () => {
  await answer("reddit");
  assert.equal((await answer("app_store")).status, 204);
  assert.equal(heard(), "reddit");
});

test("an unknown answer is refused", async () => {
  assert.equal((await answer("billboard")).status, 400);
  assert.equal(heard(), null);
});
