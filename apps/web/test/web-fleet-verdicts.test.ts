// WEB-22: the aircraft switcher's verdicts come from GET /api/me/fleet, which caps the work at 40 aircraft. The layout
// lists the whole fleet, so the route says when it stopped short and the switcher can say so instead of leaving the
// later aircraft silently without a verdict.
import "./helpers/route-harness";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FakeSupabase, type FakeUser } from "./helpers/fake-supabase";
import { sessionCookie, setCookies } from "./helpers/route-harness";
import { GET } from "../src/app/api/me/fleet/route";

const OWNER: FakeUser = { id: "00000000-0000-4000-8000-0000000000c9", email: "fleet@example.test", token: "tok-fleet" };
let db: FakeSupabase;
before(() => {
  db = new FakeSupabase();
  db.users = [OWNER];
  db.install();
  setCookies([sessionCookie(OWNER)]);
});
after(() => db.uninstall());

const fleet = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ id: `c9000000-0000-4000-8000-${String(from + i).padStart(12, "0")}`, owner_id: OWNER.id, tail_number: `N${String(from + i).padStart(3, "0")}FL` }));

test("a fleet within the cap is answered whole", async () => {
  db.insert("aircraft", ...fleet(3));
  const body = await (await GET()).json();
  assert.equal(body.aircraft.length, 3);
  assert.equal(body.truncated, false);
});

test("past 40 aircraft the route answers the first 40 by tail and says it was truncated", async () => {
  db.insert("aircraft", ...fleet(40, 3));
  const body = await (await GET()).json();
  assert.equal(body.aircraft.length, 40);
  assert.equal(body.limit, 40);
  assert.equal(body.truncated, true);
  assert.equal(body.aircraft[0].id, fleet(1)[0].id, "tail order, as the switcher lists them");
});

test("the switcher's copy: a whole sentence on error, and a line when verdicts stop short", () => {
  const rail = readFileSync(new URL("../src/ui/Rail.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(rail, /The aircraft still open/);
  assert.match(rail, /You can still open each aircraft\./);
  assert.match(rail, /What&apos;s due is shown for the first \{verdicts\.limit\} aircraft\./);
});
