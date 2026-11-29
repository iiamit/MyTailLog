import { test } from "node:test";
import assert from "node:assert/strict";
import {
  deleteAccount,
  deleteAircraftAndFiles,
  parseDeletionRequest,
} from "../src/lib/accountDeletion";

test("deletion needs an explicit confirm field", () => {
  for (const body of [
    null,
    undefined,
    "DELETE",
    {},
    { confirm: "" },
    { confirm: "yes" },
    { confirm: true },
    { confirmTail: "N734DM" },
  ]) {
    const r = parseDeletionRequest(body);
    assert.equal("error" in r && r.status, 400, JSON.stringify(body));
  }
  for (const confirm of ["DELETE", "delete", " Delete "])
    assert.deepEqual(parseDeletionRequest({ confirm }), { ok: true });
});

// Minimal Supabase stand-in: every query is a thenable chain that records its
// table and verb and resolves from `answers[table]`.
function fakeSvc(
  answers: Record<
    string,
    { data?: unknown; count?: number; error?: { message: string } }
  >,
) {
  const log: string[] = [];
  const query = (table: string, verb: string) => {
    log.push(`${verb} ${table}`);
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "not", "order", "range", "delete"])
      chain[m] = () => chain;
    chain.then = (resolve: (v: unknown) => void) =>
      resolve({
        data: null,
        count: 0,
        error: null,
        ...(verb === "select" ? answers[table] : {}),
      });
    return chain;
  };
  const svc = {
    from: (table: string) => ({
      select: () => query(table, "select"),
      delete: () => query(table, "delete"),
    }),
    auth: {
      admin: {
        deleteUser: async (id: string) => (
          log.push(`deleteUser ${id}`),
          { error: null }
        ),
      },
    },
  };
  return { svc: svc as never, log };
}

test("deletes owned aircraft, then their files, then the user", async () => {
  const { svc, log } = fakeSvc({
    aircraft: { data: [{ id: "ac1" }] },
    page: {
      data: [
        { aircraft_id: "ac1", storage_path: "ac1/p.jpg", thumbnail_path: null },
        { aircraft_id: "ac1", storage_path: "foreign/private.jpg" },
      ],
    },
    document: { data: [{ aircraft_id: "ac1", storage_path: "ac1/d.pdf" }] },
  });
  const removed: string[] = [];
  const result = await deleteAccount(svc, "u1", async (p) => {
    log.push("removeBlobs");
    removed.push(...p);
  });
  assert.deepEqual(result, { ok: true, deletedAircraft: 1 });
  assert.deepEqual(removed, ["ac1/p.jpg", "ac1/d.pdf"]);
  const at = (s: string) => log.indexOf(s);
  assert.ok(
    at("delete aircraft") > 0 &&
      at("delete aircraft") < at("removeBlobs") &&
      at("removeBlobs") < at("deleteUser u1"),
  );
});

test("refuses before removing anything when signed entries would block the cascade", async () => {
  const { svc, log } = fakeSvc({
    aircraft: { data: [{ id: "ac1" }] },
    log_entry: { count: 2 },
  });
  const result = await deleteAccount(svc, "u1", async () =>
    assert.fail("no files removed"),
  );
  assert.equal("error" in result && result.status, 409);
  assert.ok(
    !log.some((l) => l.startsWith("delete") || l.startsWith("deleteUser")),
  );
});

test("account deletion also removes private inbox originals and pending rendered pages", async () => {
  const { svc } = fakeSvc({
    aircraft: { data: [{ id: "ac1" }] },
    aircraft_inbox: {
      data: [
        {
          aircraft_id: "ac1",
          storage_path: "ac1/inbox/id/original",
          rendered_pages: [
            { storagePath: "ac1/inbox/id/page-1.jpg" },
            { storagePath: "foreign/private.jpg" },
          ],
        },
      ],
    },
  });
  const removed: string[] = [];
  assert.deepEqual(
    await deleteAccount(svc, "owner", async (paths) => {
      removed.push(...paths);
    }),
    { ok: true, deletedAircraft: 1 },
  );
  assert.deepEqual(removed, [
    "ac1/inbox/id/original",
    "ac1/inbox/id/page-1.jpg",
  ]);
});


// Aircraft deletion (COR-08) reuses storedPaths, so squawk and meter photos and
// private inbox originals go with the aircraft, then the prefix sweep catches
// anything no row pointed at.
const AIRCRAFT_ROWS = {
  page: { data: [{ aircraft_id: "ac1", storage_path: "ac1/pages/p.jpg", thumbnail_path: "ac1/pages/p-thumb.jpg" }] },
  document: { data: [{ aircraft_id: "ac1", storage_path: "ac1/docs/d.pdf" }] },
  squawk_photo: { data: [{ aircraft_id: "ac1", storage_path: "ac1/squawks/s/b.jpg", thumbnail_path: null }] },
  hours_reading: { data: [{ aircraft_id: "ac1", photo_path: "ac1/meters/r.jpg" }] },
  aircraft_inbox: {
    data: [{
      aircraft_id: "ac1",
      storage_path: "ac1/inbox/i/original",
      rendered_pages: [{ storagePath: "ac1/inbox/i/page-1.jpg" }, { storagePath: "other/private.jpg" }],
    }],
  },
};

test("after an aircraft delete no storage object remains under its prefix, inbox originals included", async () => {
  const { svc, log } = fakeSvc(AIRCRAFT_ROWS);
  const bucket = new Set([
    "ac1/pages/p.jpg", "ac1/pages/p-thumb.jpg", "ac1/docs/d.pdf", "ac1/squawks/s/b.jpg", "ac1/meters/r.jpg",
    "ac1/inbox/i/original", "ac1/inbox/i/page-1.jpg",
    "ac1/squawks/s/orphan.jpg", // uploaded, never attached: no row points at it
    "ac2/pages/keep.jpg", "other/private.jpg",
  ]);
  const byPath: string[] = [];
  const result = await deleteAircraftAndFiles(svc, "ac1", {
    removeBlobs: async (paths, ids) => {
      log.push("removeBlobs");
      assert.deepEqual(ids, ["ac1"]);
      for (const p of paths) (byPath.push(p), bucket.delete(p));
    },
    removePrefix: async (id) => {
      log.push("removePrefix");
      for (const k of [...bucket]) if (k.startsWith(`${id}/`)) bucket.delete(k);
    },
  });
  assert.deepEqual(result, { ok: true });
  // Every row-referenced file goes by exact path, including the ones the old delete missed.
  for (const p of ["ac1/squawks/s/b.jpg", "ac1/meters/r.jpg", "ac1/inbox/i/original", "ac1/inbox/i/page-1.jpg"])
    assert.ok(byPath.includes(p), p);
  assert.ok(!byPath.includes("other/private.jpg"), "a path outside the aircraft is never removed");
  assert.deepEqual([...bucket].filter((k) => k.startsWith("ac1/")), []);
  assert.deepEqual([...bucket].sort(), ["ac2/pages/keep.jpg", "other/private.jpg"]);
  const at = (s: string) => log.indexOf(s);
  assert.ok(at("delete aircraft") < at("removeBlobs") && at("removeBlobs") < at("removePrefix"));
});

test("a failed aircraft delete removes no files", async () => {
  const { svc } = fakeSvc(AIRCRAFT_ROWS);
  const failing = {
    ...(svc as Record<string, unknown>),
    from: (table: string) => table === "aircraft"
      ? { delete: () => ({ eq: async () => ({ error: { message: "signed entries can't be deleted" } }) }) }
      : (svc as { from: (t: string) => unknown }).from(table),
  };
  const result = await deleteAircraftAndFiles(failing as never, "ac1", {
    removeBlobs: async () => assert.fail("no files removed"),
    removePrefix: async () => assert.fail("no prefix sweep"),
  });
  assert.deepEqual(result, { error: "signed entries can't be deleted" });
});
