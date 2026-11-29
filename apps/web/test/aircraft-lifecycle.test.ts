import { test } from "node:test";
import assert from "node:assert/strict";
import { deleteOwnedAircraft, lifecycleResponse, parseTransfer, transferOwnedAircraft } from "../src/lib/aircraftLifecycle";
import { revokeLink } from "../src/lib/mechanicLink";

// DAT-07: DELETE /api/aircraft/{id} and POST /api/aircraft/{id}/transfer (09 §4.13) share these.
const AC = "10000000-0000-4000-8000-000000000001";
const OWNER = "00000000-0000-4000-8000-00000000000a";

type Role = "owner" | "editor" | "viewer" | "stranger";
type Db = Parameters<typeof deleteOwnedAircraft>[0];

/**
 * A Supabase stand-in as `role` sees it through RLS: a stranger can't see the aircraft at all; an editor or
 * viewer sees it with someone else's owner_id. Every query is a chain that records "verb table" and resolves
 * from `answer`.
 */
function fakeDb(role: Role, answer: (table: string, verb: string) => { data?: unknown; count?: number; error?: { message: string } | null } = () => ({})) {
  const log: string[] = [];
  const rpcs: { name: string; args: unknown }[] = [];
  const from = (table: string) => {
    let verb = "select";
    const resolve = () => {
      log.push(`${verb} ${table}`);
      if (table === "aircraft" && verb === "select")
        return { data: role === "stranger" ? null : { owner_id: role === "owner" ? OWNER : "someone-else", tail_number: "N734DM" }, error: null };
      return { data: [], count: 0, error: null, ...answer(table, verb) };
    };
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "gt", "not", "in", "order", "range"]) chain[m] = () => chain;
    for (const v of ["delete", "update", "insert"]) chain[v] = () => ((verb = v), chain);
    chain.maybeSingle = async () => resolve();
    chain.then = (ok: (v: unknown) => void, bad: (e: unknown) => void) => Promise.resolve().then(resolve).then(ok, bad);
    return chain;
  };
  const rpc = async (name: string, args: unknown) => (rpcs.push({ name, args }), { data: null, error: null });
  return { db: { from, rpc } as unknown as Db, log, rpcs };
}

const userOf = (role: Role) => ({ id: role === "owner" ? OWNER : `${role}-id`, email: `${role}@example.test` });
const storage = () => {
  const removed: string[] = [];
  return { removed, storage: { removeBlobs: async (p: string[]) => void removed.push(...p), removePrefix: async (id: string) => void removed.push(`${id}/`) } };
};

for (const role of ["editor", "viewer"] as const) {
  test(`${role}: delete and transfer are refused with 403 before anything changes`, async () => {
    const { db, log, rpcs } = fakeDb(role);
    const { storage: s, removed } = storage();
    const del = await deleteOwnedAircraft(db, userOf(role).id, AC, { confirmTail: "N734DM" }, s);
    assert.deepEqual(del, { error: "Only the owner can do this.", code: "owner_only", status: 403 });
    const svcCalls: string[] = [];
    const moved = await transferOwnedAircraft(db, () => (svcCalls.push("service"), db), userOf(role), AC, { newOwnerEmail: "new@example.test", keepAccessAs: "viewer" });
    assert.equal("error" in moved && moved.status, 403);
    assert.deepEqual(log, ["select aircraft", "select aircraft"], "only the ownership read ran");
    assert.deepEqual(rpcs, []);
    assert.deepEqual(svcCalls, [], "the service client is never created");
    assert.deepEqual(removed, []);
  });
}

test("an aircraft the caller can't see is 404, and a malformed id never reaches the database", async () => {
  const { db, log } = fakeDb("stranger");
  const { storage: s } = storage();
  assert.equal(((await deleteOwnedAircraft(db, "stranger-id", AC, { confirmTail: "N734DM" }, s)) as { status: number }).status, 404);
  assert.equal(((await deleteOwnedAircraft(db, "stranger-id", "not-a-uuid", { confirmTail: "N734DM" }, s)) as { status: number }).status, 404);
  assert.deepEqual(log, ["select aircraft"]);
});

test("owner delete: the typed tail must match (any case) before anything is removed", async () => {
  for (const body of [null, {}, { confirmTail: "" }, { confirmTail: "N734D" }, { confirm: "DELETE" }]) {
    const { db, log } = fakeDb("owner");
    const { storage: s, removed } = storage();
    const r = await deleteOwnedAircraft(db, OWNER, AC, body, s);
    assert.equal("error" in r && r.status, 400, JSON.stringify(body));
    assert.deepEqual(log, ["select aircraft"]);
    assert.deepEqual(removed, []);
  }
});

test("owner delete: rows go first, then the files", async () => {
  const { db, log } = fakeDb("owner", (table, verb) =>
    table === "page" && verb === "select" ? { data: [{ aircraft_id: AC, storage_path: `${AC}/pages/p.jpg`, thumbnail_path: null }] } : {});
  const { storage: s, removed } = storage();
  assert.deepEqual(await deleteOwnedAircraft(db, OWNER, AC, { confirmTail: " n734dm " }, s), { ok: true });
  assert.ok(log.indexOf("delete aircraft") > log.indexOf("select page"), "paths are collected before the cascade");
  assert.deepEqual(removed, [`${AC}/pages/p.jpg`, `${AC}/`]);
});

test("owner delete: signed entries are refused with 409 and nothing is removed", async () => {
  const { db, log } = fakeDb("owner", (table) => (table === "log_entry" ? { count: 2 } : {}));
  const { storage: s, removed } = storage();
  const r = await deleteOwnedAircraft(db, OWNER, AC, { confirmTail: "N734DM" }, s);
  assert.equal("error" in r && r.code, "signed_entries");
  assert.equal("error" in r && r.status, 409);
  assert.ok(!log.includes("delete aircraft"));
  assert.deepEqual(removed, []);
});

test("transfer body: an email and keepAccessAs viewer or none", () => {
  assert.deepEqual(parseTransfer({ newOwnerEmail: " New@Example.test ", keepAccessAs: "none" }), { newOwnerEmail: "new@example.test", keepAccessAs: "none" });
  for (const body of [null, { newOwnerEmail: "x", keepAccessAs: "none" }, { newOwnerEmail: "a@b.co" }, { newOwnerEmail: "a@b.co", keepAccessAs: "editor" }])
    assert.equal(("error" in parseTransfer(body)) && (parseTransfer(body) as { status: number }).status, 400, JSON.stringify(body));
});

test("owner transfer: the RPC moves it, live links are counted, and keepAccessAs viewer shares it back", async () => {
  const { db, rpcs } = fakeDb("owner", (table, verb) => (verb === "select" && table === "record_room" ? { count: 2 } : verb === "select" && table === "mechanic_link" ? { count: 1 } : {}));
  const svc = fakeDb("owner");
  const r = await transferOwnedAircraft(db, () => svc.db, userOf("owner"), AC, { newOwnerEmail: "New@example.test", keepAccessAs: "viewer" });
  assert.deepEqual(r, { ok: true, revokedRooms: 2, revokedLinks: 1, partial: false });
  assert.deepEqual(rpcs, [{ name: "transfer_aircraft", args: { target_aircraft: AC, new_owner_email: "new@example.test" } }]);
  assert.deepEqual(svc.log.sort(), ["insert aircraft_share", "update mechanic_link", "update record_room"]);
});

test("owner transfer: an unknown account is 404 and nothing is cleaned up", async () => {
  const { db } = fakeDb("owner");
  (db as unknown as { rpc: unknown }).rpc = async () => ({ data: null, error: { message: "No MyTailLog account for x@example.test" } });
  let serviceUsed = false;
  const r = await transferOwnedAircraft(db, () => ((serviceUsed = true), db), userOf("owner"), AC, { newOwnerEmail: "x@example.test", keepAccessAs: "none" });
  assert.equal("error" in r && r.code, "no_account");
  assert.equal(serviceUsed, false);
});

test("owner transfer: a failed clean-up is reported as partial, never undone", async () => {
  const { db } = fakeDb("owner");
  const r = await transferOwnedAircraft(db, () => { throw new Error("no service key"); }, userOf("owner"), AC, { newOwnerEmail: "new@example.test", keepAccessAs: "none" });
  assert.deepEqual(r, { ok: true, revokedRooms: 0, revokedLinks: 0, partial: true });
});

// The route layer shared by DELETE /api/aircraft/{id} and POST /api/aircraft/{id}/transfer.
const req = (body: string, type = "application/json") =>
  new Request(`https://mytaillog.test/api/aircraft/${AC}`, { method: "POST", headers: { "content-type": type }, body });

test("route: no session is 401 and nothing runs", async () => {
  let ran = false;
  const res = await lifecycleResponse(req('{"confirmTail":"N734DM"}'), null, async () => ((ran = true), { ok: true as const }));
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: "Not signed in.", code: "unauthorized" });
  assert.equal(ran, false);
});

test("route: a body that isn't JSON (or isn't parseable) is refused 400 and nothing is removed or moved", async () => {
  for (const r of [req('{"confirmTail":"N734DM"}', "text/plain"), req("confirmTail=N734DM", "application/x-www-form-urlencoded"), req("{not json")]) {
    const { db, log, rpcs } = fakeDb("owner");
    const { storage: s, removed } = storage();
    const del = await lifecycleResponse(r.clone(), userOf("owner"), (u, body) => deleteOwnedAircraft(db, u.id, AC, body, s));
    assert.equal(del.status, 400);
    assert.equal((await del.json()).code, "confirm_mismatch");
    const moved = await lifecycleResponse(r, userOf("owner"), (u, body) => transferOwnedAircraft(db, () => db, u, AC, body));
    assert.equal(moved.status, 400);
    assert.ok(!log.includes("delete aircraft"));
    assert.deepEqual(rpcs, []);
    assert.deepEqual(removed, []);
  }
});

test("route: an owner's JSON delete returns 200 { ok }, an editor's 403", async () => {
  const owner = fakeDb("owner");
  const ok = await lifecycleResponse(req('{"confirmTail":"N734DM"}'), userOf("owner"), (u, body) => deleteOwnedAircraft(owner.db, u.id, AC, body, storage().storage));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true });
  const editor = fakeDb("editor");
  const no = await lifecycleResponse(req('{"confirmTail":"N734DM"}'), userOf("editor"), (u, body) => deleteOwnedAircraft(editor.db, u.id, AC, body, storage().storage));
  assert.equal(no.status, 403);
  assert.equal((await no.json()).code, "owner_only");
});

// PATCH /api/aircraft/{id}/mechanic-links/{linkId} (0133's revoke_mechanic_link).
const LINK = "20000000-0000-4000-8000-000000000001";
const linkDb = (answer: { data: unknown; error: { code?: string; message: string } | null }) =>
  ({ rpc: async () => answer }) as unknown as Parameters<typeof revokeLink>[0];

test("link revoke: edit access lost before the RPC is 403 viewer_read_only, not a retryable 500", async () => {
  assert.deepEqual(await revokeLink(linkDb({ data: null, error: { code: "42501", message: "You don't have edit access" } }), AC, LINK),
    { error: "You don't have edit access to this aircraft.", code: "viewer_read_only", status: 403 });
  assert.equal(((await revokeLink(linkDb({ data: null, error: { code: "XX000", message: "boom" } }), AC, LINK)) as { status: number }).status, 500);
  assert.equal(((await revokeLink(linkDb({ data: null, error: null }), AC, LINK)) as { status: number }).status, 404);
  assert.equal(((await revokeLink(linkDb({ data: null, error: null }), AC, "nope")) as { status: number }).status, 404);
  assert.deepEqual(await revokeLink(linkDb({ data: { id: LINK, revokedAt: "2026-11-28T00:00:00Z", alreadyRevoked: true }, error: null }), AC, LINK),
    { id: LINK, revokedAt: "2026-11-28T00:00:00Z", alreadyRevoked: true });
});
