// TST-02: the HTTP authorization (BOLA) matrix. Every route handler under src/app/api is imported and called as an
// anonymous visitor, the outsider (who owns another aircraft), A's viewer, editor and owner, and for routes with a
// child id the outsider again with their own aircraft id and A's child id (cross-aircraft). The handlers run
// unchanged against a fake Supabase reached through fetch (helpers/fake-supabase.ts), so the service-role paths a
// route takes are exercised too. Refusals must have the expected status, return nothing of A's (no "CANARY" text,
// no A row id the request did not name), write nothing on A and call no outside service.
import "./helpers/route-harness";
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NextRequest } from "next/server";
import { apiRoutes, sessionCookie, setCookies, HTTP_METHODS } from "./helpers/route-harness";
import { A, B, IDS, USERS, CANARY, OAUTH_TOKEN, buildWorld, secretIds } from "./helpers/authz-world";
import { MATRIX, paramValue, type Level, type MatrixRow, type Target, type Body } from "./helpers/api-authz-matrix";
import type { FakeSupabase, FakeUser, WriteLog } from "./helpers/fake-supabase";

const ROOT = fileURLToPath(new URL("../src/app/api", import.meta.url));
const CRON = "cron-secret-for-authz-matrix";
const ROUTES = apiRoutes(ROOT);
const RANK: Record<Level, number> = { viewer: 1, editor: 2, owner: 3 };
type OAuthCaller = `oauth-${keyof typeof OAUTH_TOKEN}`;
type Caller = "anon" | "outsider" | "viewer" | "editor" | "owner" | "admin" | "cron" | "cross" | OAuthCaller;
const A_TARGET: Target = { aircraft: A, ids: IDS };
const CROSS_TARGET: Target = { aircraft: B, ids: IDS };

const env: Record<string, string | undefined> = {};
before(() => {
  const set = (k: string, v: string) => { env[k] = process.env[k]; process.env[k] = v; };
  set("CRON_SECRET", CRON);
  set("ENCRYPTION_KEY", "authz-matrix-encryption-key-0123456789abcdef");
  set("OIDC_COOKIE_SECRET", "authz-matrix-oidc-cookie-secret-0123456789abcdef");
  set("NEXT_PUBLIC_SITE_URL", "http://localhost:3000");
  // The allowed callers reach the model and email stubs in helpers/authz-world.ts.
  set("OPENAI_API_KEY", "sk-test-not-real");
  set("AI_SHARED_PROVIDER", "openai");
  set("RESEND_API_KEY", "re_test_not_real");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  set("OIDC_JWKS", JSON.stringify({ keys: [{ ...privateKey.export({ format: "jwk" }), kid: "authz-test", use: "sig", alg: "RS256" }] }));
});
after(() => {
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});

const methodsOf = async (file: string) => {
  const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
  return { mod, methods: HTTP_METHODS.filter((m) => typeof mod[m] === "function") };
};

test("every API route and method has a matrix row, and every row names a live route", async () => {
  const seen = new Set<string>();
  const missing: string[] = [];
  for (const r of ROUTES) {
    const { methods } = await methodsOf(r.file);
    assert.ok(methods.length > 0, `${r.route} exports no HTTP method`);
    for (const m of methods) {
      const key = `${m} ${r.route}`;
      seen.add(key);
      if (!MATRIX[key]) missing.push(key);
    }
  }
  assert.deepEqual(missing, [], `add a row to test/helpers/api-authz-matrix.ts for: ${missing.join(", ")}`);
  const stale = Object.keys(MATRIX).filter((k) => !seen.has(k));
  assert.deepEqual(stale, [], `remove matrix rows for routes or methods that no longer exist: ${stale.join(", ")}`);
  for (const [k, row] of Object.entries(MATRIX)) {
    if (row.gate === "aircraft" || row.gate === "owner-row") assert.ok(row.gate === "owner-row" || row.min, `${k}: an aircraft row needs min`);
    if (row.gate === "public" || row.outsider === "empty" || row.anon || row.allow) assert.ok(row.why, `${k}: say why this route is open or differs`);
    if (row.allow) assert.ok(!row.allow.some((s) => [401, 403, 404].includes(s)), `${k}: allow must not contain a refusal status`);
    if (row.status) assert.equal(row.gate, "public", `${k}: status is for public rows`);
  }
});

type Run = { status: number; text: string; db: FakeSupabase; requestText: string };

async function call(mod: Record<string, unknown>, method: string, route: string, params: string[], row: MatrixRow, caller: Caller, t: Target): Promise<Run> {
  const db = buildWorld();
  db.install();
  try {
    const values: Record<string, string | string[]> = {};
    let path = route;
    for (const p of params) {
      const v = paramValue(route, p, t);
      values[p] = v;
      path = path.replace(new RegExp(`\\[(\\.\\.\\.)?${p}\\]`), Array.isArray(v) ? v.join("/") : v);
    }
    const url = `http://localhost:3000${path}${row.query?.(t) ?? ""}`;
    const headers = new Headers();
    const oauth = caller.startsWith("oauth-") ? OAUTH_TOKEN[caller.slice(6) as keyof typeof OAUTH_TOKEN] : null;
    const user: FakeUser | null =
      caller === "anon" || caller === "cron" || oauth ? null : caller === "cross" ? USERS.outsider : USERS[caller as keyof typeof USERS];
    if (user) {
      headers.set("authorization", `Bearer ${user.token}`);
      setCookies([sessionCookie(user)]);
    } else setCookies([]);
    if (caller === "cron") headers.set("authorization", `Bearer ${CRON}`);
    if (oauth) headers.set("authorization", `Bearer ${oauth}`);
    let body: BodyInit | undefined;
    const b: Body | undefined = ["GET", "HEAD"].includes(method) ? undefined : row.body?.(t, caller === "cross" ? "outsider" : caller) ?? { json: {} };
    if (b && "json" in b) { body = JSON.stringify(b.json); headers.set("content-type", "application/json"); }
    else if (b && "raw" in b) { body = b.raw; headers.set("content-type", b.type); }
    else if (b && "form" in b) {
      const fd = new FormData();
      for (const [k, v] of Object.entries(b.form)) fd.set(k, typeof v === "string" ? v : new File([v.bytes as BlobPart], v.name, { type: v.type }));
      body = fd;
    }
    const requestText = url + (b ? JSON.stringify(b) : "");
    const handler = mod[method] as (req: Request, ctx: { params: Promise<Record<string, string | string[]>> }) => Promise<Response>;
    const res = await handler(new NextRequest(url, { method, headers, body }), { params: Promise.resolve(values) });
    const text = method === "HEAD" ? "" : Buffer.from(await res.arrayBuffer()).toString("latin1");
    return { status: res.status, text, db, requestText };
  } finally {
    db.uninstall();
    setCookies([]);
  }
}

/** Audit rows a refusal is expected to write (the OAuth denial log names the aircraft that was asked for). */
const AUDIT = new Set(["oauth_access_log"]);
const touchesA = (w: WriteLog) =>
  !AUDIT.has(w.table) && w.rows.some((r) => r.aircraft_id === A || (w.table === "aircraft" && r.id === A) || String(r.path ?? "").startsWith(`${A}/`) ||
    r.user_id === USERS.owner.id || (w.table === "profile" && r.id === USERS.owner.id));

/** Nothing of A's (or the owner's personal rows) in the body, unless the request itself named that id. */
function assertNoLeak(run: Run, label: string, opts: { aircraftData: boolean; ownerData: boolean }) {
  if (!opts.ownerData) assert.doesNotMatch(run.text, new RegExp(`${CANARY}-ME`), `${label}: the owner's personal data leaked`);
  if (opts.aircraftData) return;
  assert.doesNotMatch(run.text, new RegExp(`${CANARY}-A`), `${label}: A's data leaked`);
  assert.doesNotMatch(run.text, /CANARY-BLOB/, `${label}: one of A's files leaked`);
  for (const id of secretIds()) if (!run.requestText.includes(id)) assert.ok(!run.text.includes(id), `${label}: A's id ${id} leaked`);
}

function assertRefused(run: Run, label: string, statuses: number[], ownerData = false) {
  assert.ok(statuses.includes(run.status), `${label}: expected ${statuses.join("/")}, got ${run.status} ${run.text.slice(0, 160)}`);
  assertNoLeak(run, label, { aircraftData: false, ownerData });
  const wrote = run.db.writes.filter(touchesA);
  assert.deepEqual(wrote.map((w) => `${w.who} ${w.op} ${w.table}`), [], `${label}: wrote to A`);
  assert.deepEqual(run.db.external, [], `${label}: called an outside service`);
}

/** A caller who may act must reach the success path (2xx, or a redirect for the OAuth hand-offs). A 400 or 500
 * would mean the route never got past validation or setup, so the authorization check behind it went untested.
 * A row may list other statuses in `allow` only with a `why` (checked in the coverage test). */
function assertPassed(run: Run, label: string, row: MatrixRow) {
  const ok = row.allow ? row.allow.includes(run.status) : run.status >= 200 && run.status < 300;
  assert.ok(ok, `${label}: expected to succeed, got ${run.status} ${run.text.slice(0, 160)}`);
}

for (const r of ROUTES) {
  describe(r.route, () => {
    let loaded: Awaited<ReturnType<typeof methodsOf>>;
    before(async () => { loaded = await methodsOf(r.file); });
    for (const method of HTTP_METHODS) {
      const key = `${method} ${r.route}`;
      const row = MATRIX[key];
      if (!row) continue; // reported by the coverage test
      const run = (caller: Caller, t: Target = A_TARGET) => {
        assert.ok(loaded.methods.includes(method), `${key} is not exported`);
        return call(loaded.mod, method, r.route, r.params, row, caller, t);
      };
      const anonStatus = row.anon ?? 401;
      const deny = row.deny ?? [403, 404];

      if (row.gate === "aircraft") {
        const min = RANK[row.min!];
        test(`${method} anonymous is refused`, async () => assertRefused(await run("anon"), `${key} anon`, [anonStatus]));
        test(`${method} outsider gets nothing of A's`, async () => {
          const out = await run("outsider");
          if (row.outsider === "empty") {
            assert.ok(out.status >= 200 && out.status < 300, `${key} outsider: expected an empty 2xx, got ${out.status}`);
            assertRefused(out, `${key} outsider`, [out.status]);
          } else assertRefused(out, `${key} outsider`, deny);
        });
        for (const role of ["viewer", "editor", "owner"] as const) {
          test(`${method} ${role} ${RANK[role] >= min ? "passes" : "is refused"}`, async () => {
            const out = await run(role);
            if (RANK[role] >= min) {
              assertPassed(out, `${key} ${role}`, row);
              assertNoLeak(out, `${key} ${role}`, { aircraftData: true, ownerData: role === "owner" });
            } else assertRefused(out, `${key} ${role}`, deny);
          });
        }
        const childParams = r.params.filter((p) => p !== "id");
        const wantsCross = row.cross !== false && (row.cross || (r.route.startsWith("/api/aircraft/[id]/") && childParams.length > 0));
        if (wantsCross)
          test(`${method} cross-aircraft: the outsider's own aircraft with A's child id is refused`, async () =>
            assertRefused(await run("cross", CROSS_TARGET), `${key} cross`, row.cross || [403, 404]));
      } else if (row.gate === "owner-row") {
        test(`${method} anonymous is refused`, async () => assertRefused(await run("anon"), `${key} anon`, [anonStatus]));
        for (const role of ["outsider", "viewer", "editor"] as const)
          test(`${method} ${role} cannot act on the owner's row`, async () => assertRefused(await run(role), `${key} ${role}`, deny));
        test(`${method} owner passes`, async () => assertPassed(await run("owner"), `${key} owner`, row));
      } else if (row.gate === "signed-in") {
        test(`${method} anonymous is refused`, async () => assertRefused(await run("anon"), `${key} anon`, [anonStatus]));
        test(`${method} outsider passes and sees nothing of A's`, async () => {
          const out = await run("outsider");
          assertPassed(out, `${key} outsider`, row);
          assertNoLeak(out, `${key} outsider`, { aircraftData: false, ownerData: false });
          assert.deepEqual(out.db.writes.filter(touchesA).map((w) => `${w.op} ${w.table}`), [], `${key} outsider wrote to A`);
        });
        for (const role of ["viewer", "editor", "owner"] as const)
          test(`${method} ${role} passes`, async () => {
            const out = await run(role);
            assertPassed(out, `${key} ${role}`, row);
            assertNoLeak(out, `${key} ${role}`, { aircraftData: true, ownerData: role === "owner" });
            if (role !== "owner")
              assert.deepEqual(out.db.writes.filter((w) => w.rows.some((x) => x.user_id === USERS.owner.id || (w.table === "profile" && x.id === USERS.owner.id))).map((w) => w.table), [], `${key} ${role} wrote the owner's own rows`);
          });
      } else if (row.gate === "cron") {
        for (const caller of ["anon", "outsider", "owner"] as const)
          test(`${method} ${caller} without the cron secret is refused`, async () => assertRefused(await run(caller), `${key} ${caller}`, [401, 403]));
      } else if (row.gate === "oauth") {
        for (const caller of ["anon", "outsider", "owner"] as const)
          test(`${method} ${caller} without an OAuth access token is refused`, async () => assertRefused(await run(caller), `${key} ${caller}`, [401]));
        const scoped = r.params.includes("id");
        for (const caller of ["oauth-outsider", "oauth-editor", "oauth-revoked"] as const)
          test(`${method} ${caller}: a token with no live grant on A ${scoped ? "is refused" : "lists nothing of A's"}`, async () => {
            const out = await run(caller);
            if (scoped) assertRefused(out, `${key} ${caller}`, [403, 404]);
            else {
              assertPassed(out, `${key} ${caller}`, row);
              assertNoLeak(out, `${key} ${caller}`, { aircraftData: false, ownerData: false });
            }
          });
        test(`${method} oauth-owner with a grant on A passes`, async () => {
          const out = await run("oauth-owner");
          assertPassed(out, `${key} oauth-owner`, row);
          if (!scoped || method === "GET") assert.match(out.text, scoped ? /./ : new RegExp(A), `${key} oauth-owner: expected A in the answer`);
        });
      } else if (row.gate === "admin") {
        test(`${method} anonymous is refused`, async () => assertRefused(await run("anon"), `${key} anon`, [401, 404]));
        for (const caller of ["outsider", "owner"] as const)
          test(`${method} ${caller} (not an admin) is refused`, async () => assertRefused(await run(caller), `${key} ${caller}`, [403, 404]));
        test(`${method} admin passes`, async () => assertPassed(await run("admin"), `${key} admin`, row));
      } else {
        for (const caller of ["anon", "outsider"] as const)
          test(`${method} public: ${caller} gets nothing of A's and writes nothing`, async () => {
            const out = await run(caller);
            if (row.status) assert.equal(out.status, row.status, `${key} ${caller}: expected ${row.status}, got ${out.status} ${out.text.slice(0, 160)}`);
            assertNoLeak(out, `${key} ${caller}`, { aircraftData: false, ownerData: false });
            assert.deepEqual(out.db.writes.filter(touchesA).map((w) => `${w.op} ${w.table}`), [], `${key} ${caller} wrote to A`);
          });
      }
    }
  });
}
