// A fake Supabase backend reached through globalThis.fetch, so route handlers run unchanged with the real
// supabase-js clients (cookie, Bearer and service). It emulates PostgREST, GoTrue's /user, Storage and the RPCs the
// API routes call, and applies an approximation of the row-level security in supabase/migrations: aircraft rows are
// readable by owner, editor and viewer, writable by owner and editor, a few tables are owner-only, and per-user
// tables are private to their user. The real policies are asserted against Postgres by the pgserver suites
// (scripts/test-*.py, supabase/tests/*.sql); this fake only has to be strict enough that the HTTP layer, and any
// service-role path a route takes, can be tested for authorization (TST-02).

export type Row = Record<string, unknown>;
export type Role = "owner" | "editor" | "viewer";
export type FakeUser = { id: string; email: string; token: string; isAdmin?: boolean; /** Defaults to now: a fresh sign-in. */ lastSignInAt?: string; /** auth.users.created_at (default 2025-01-01). */ createdAt?: string };
type Who = { kind: "service" } | { kind: "anon" } | { kind: "user"; user: FakeUser };
export type WriteLog = { who: string; table: string; op: string; rows: Row[] };
type RpcResult = { data?: unknown; error?: { code: string; message: string }; status?: number };
type RpcHandler = (args: Record<string, unknown>, ctx: { who: Who; db: FakeSupabase }) => RpcResult;

export const FAKE_URL = "http://fake.supabase.test";
export const ANON_KEY = "fake-anon-key";
export const SECRET_KEY = "sb_secret_fake_service_key";

/** Tables only the aircraft's owner can read or write (0080 record_room, 0118 aircraft_expense, 0015 share). */
const OWNER_ONLY = new Set(["aircraft_expense", "record_room", "record_room_view", "backup_run", "pending_transfer"]);
/** Tables only the owner and editors can read (0076 mlink_manage, mlink_view_read). */
const EDITOR_ONLY = new Set(["mechanic_link", "mechanic_link_view"]);
/** Spec-allowed viewer writes (0115 and the SEC rule in lib/sync/mutations): a squawk they report, its photos, a snooze. */
const VIEWER_INSERT = new Set(["squawk", "squawk_photo", "reminder_snooze"]);
/** Per-user tables: the row's user column must be the caller. */
const USER_COLUMN: Record<string, string> = {
  profile: "id", ai_consent: "user_id", ai_consent_exemption: "user_id", notification: "user_id", device_token: "user_id", sync_mutation: "user_id", ai_usage: "user_id",
  reminder_log: "user_id", growth_event: "user_id", entry_signing_challenge: "user_id", signing_credential: "user_id",
  oauth_client: "owner_id", oauth_account_grant: "user_id", onboarding_email_log: "user_id",
};
/** Tables with no tenant column that every signed-in user may read (reference data). */
const PUBLIC_READ = new Set(["ad_catalog", "ad_catalog_model", "ad_reference", "app_setting", "sync_retention", "service_provider"]);

export class FakeSupabase {
  users: FakeUser[] = [];
  tables: Record<string, Row[]> = {};
  blobs = new Map<string, Uint8Array>();
  writes: WriteLog[] = [];
  external: string[] = [];
  rpcCalls: { who: string; fn: string; args: Record<string, unknown> }[] = [];
  rpc: Record<string, RpcHandler> = {};
  rateHits = new Map<string, number>();
  private realFetch = globalThis.fetch;

  constructor() {
    const editable = (args: Record<string, unknown>, who: Who) => {
      const a = String(args.target_aircraft ?? args.p_aircraft_id ?? args.aircraft_id ?? "");
      const r = who.kind === "user" ? this.role(who.user.id, a) : null;
      return r === "owner" || r === "editor";
    };
    const inboxItem = (args: Record<string, unknown>, who: Who) => {
      if (who.kind !== "user" || !editable({ target_aircraft: args.p_aircraft }, who)) return null;
      const item = (this.tables.aircraft_inbox ?? []).find((r) => r.id === args.p_id && r.aircraft_id === args.p_aircraft);
      return item && (item.created_by === who.user.id || this.role(who.user.id, String(args.p_aircraft)) === "owner") ? item : null;
    };
    this.rpc = {
      can_edit_aircraft: (args, { who }) => ({ data: who.kind === "service" || editable(args, who) }),
      has_aircraft_access: (args, { who }) => ({
        data: who.kind === "service" || (who.kind === "user" && !!this.role(who.user.id, String(args.target_aircraft))),
      }),
      // 0220: service role only; one fixed window per key (the windows never roll over inside a test).
      public_rate_hit: (args, { who }) => {
        if (who.kind !== "service") return denied("permission denied for function public_rate_hit");
        const key = String(args.p_key);
        const n = (this.rateHits.get(key) ?? 0) + 1;
        this.rateHits.set(key, n);
        return { data: n > Number(args.p_limit) ? Number(args.p_window_seconds) : 0 };
      },
      set_ai_consent: (args, { who }) => {
        if (who.kind !== "service") return denied("Permission API only");
        const now = new Date().toISOString();
        if (args.p_granted) {
          for (const provider of ["anthropic", "openai"]) {
            const row = (this.tables.ai_consent ?? []).find((r) => r.user_id === args.p_user_id && r.provider === provider);
            if (row) Object.assign(row, { version: args.p_version, granted_at: now, revoked_at: null });
            else this.insert("ai_consent", { user_id: args.p_user_id, provider, version: args.p_version, granted_at: now, revoked_at: null });
          }
        } else {
          this.tables.ai_consent_exemption = (this.tables.ai_consent_exemption ?? []).filter((r) => r.user_id !== args.p_user_id);
          for (const row of this.tables.ai_consent ?? []) if (row.user_id === args.p_user_id) row.revoked_at = now;
        }
        return { data: null };
      },
      my_ai_key_metadata: () => ({ data: [] }),
      my_mfb_status: () => ({ data: [] }),
      my_backup_destinations: () => ({ data: [] }),
      shared_key_cost_today: () => ({ data: 0 }),
      reserve_ai_call_v2: () => ({ data: false }),
      reserve_ai_call: () => ({ data: false }),
      claim_background_job: () => ({ data: false }),
      // The caller's own receipt (sync_mutation is per user); echoes the result like the real function.
      record_sync_result: (args, { who }) => {
        if (who.kind !== "user") return denied("not signed in");
        const m = args.p_mutation as Row;
        this.insert("sync_mutation", { id: m.id, user_id: who.user.id, aircraft_id: m.aircraftId, request: m, response: args.p_result });
        this.writes.push({ who: `user:${who.user.email}`, table: "sync_mutation", op: "insert", rows: [{ id: m.id, user_id: who.user.id }] });
        return { data: args.p_result };
      },
      // 0134: security definer; closes only auth.uid()'s own open conflict, true when one was closed.
      resolve_sync_conflict: (args, { who }) => {
        if (who.kind !== "user") return denied("Authentication required");
        if (args.p_resolution !== "take_theirs" && args.p_resolution !== "discard") return { error: { code: "22023", message: "Unsupported resolution" }, status: 400 };
        const row = (this.tables.sync_mutation ?? []).find((r) =>
          r.user_id === who.user.id && r.id === args.p_id && r.status === "conflict" && r.resolved_at == null);
        if (!row) return { data: false };
        Object.assign(row, { resolution: args.p_resolution, resolved_at: new Date().toISOString() });
        this.writes.push({ who: this.whoName(who), table: "sync_mutation", op: "update", rows: [row] });
        return { data: true };
      },
      // 0133: security definer; 42501 unless the caller can edit p_aircraft, null when the link is not on it.
      // Sets revoked_at once and never clears it.
      revoke_mechanic_link: (args, { who }) => {
        if (who.kind !== "user" || !editable({ target_aircraft: args.p_aircraft }, who)) return denied("You don't have edit access to this aircraft.");
        const link = (this.tables.mechanic_link ?? []).find((r) => r.id === args.p_link && r.aircraft_id === args.p_aircraft);
        if (!link) return { data: null };
        const alreadyRevoked = link.revoked_at != null;
        link.revoked_at ??= new Date().toISOString();
        this.writes.push({ who: this.whoName(who), table: "mechanic_link", op: "update", rows: [link] });
        return { data: { id: link.id, revokedAt: link.revoked_at, alreadyRevoked } };
      },
      // 0015: security definer; only the owner, to an existing account other than their own (plain raises, P0001).
      transfer_aircraft: (args, { who }) => {
        const ac = (this.tables.aircraft ?? []).find((a) => a.id === args.target_aircraft);
        if (who.kind !== "user" || !ac || ac.owner_id !== who.user.id) return { error: { code: "P0001", message: "Only the owner can transfer this aircraft" }, status: 400 };
        const email = String(args.new_owner_email ?? "").toLowerCase();
        const next = this.users.find((u) => u.email.toLowerCase() === email);
        if (!next) return { error: { code: "P0001", message: `No MyTailLog account for ${email}` }, status: 400 };
        if (next.id === who.user.id) return { error: { code: "P0001", message: "You already own this aircraft" }, status: 400 };
        ac.owner_id = next.id;
        this.writes.push({ who: this.whoName(who), table: "aircraft", op: "update", rows: [ac] });
        return { data: null };
      },
      // 0195: security definer; owner only. One pending transfer per aircraft; the row keeps only the token hash.
      create_pending_transfer: (args, { who }) => {
        const ac = (this.tables.aircraft ?? []).find((a) => a.id === args.p_aircraft);
        if (who.kind !== "user" || !ac || ac.owner_id !== who.user.id) return denied("Only the owner can transfer this aircraft");
        if ((this.tables.pending_transfer ?? []).some((r) => r.aircraft_id === ac.id && r.status === "pending")) {
          return { error: { code: "23505", message: "A transfer of this aircraft is already pending. Cancel it first." }, status: 409 };
        }
        const row: Row = {
          id: crypto.randomUUID(), aircraft_id: ac.id, from_owner: who.user.id, buyer_email: String(args.p_buyer_email).toLowerCase(),
          token_hash: args.p_token_hash, keep_access_as: args.p_keep_access, status: "pending",
          expires_at: new Date(Date.now() + 14 * 86_400_000).toISOString(),
        };
        this.insert("pending_transfer", row);
        this.writes.push({ who: this.whoName(who), table: "pending_transfer", op: "insert", rows: [row] });
        return { data: { id: row.id, expires_at: row.expires_at, tail: ac.tail_number } };
      },
      cancel_pending_transfer: (args, { who }) => {
        const ac = (this.tables.aircraft ?? []).find((a) => a.id === args.p_aircraft);
        if (who.kind !== "user" || !ac || ac.owner_id !== who.user.id) return denied("Only the owner can cancel this transfer");
        const rows = (this.tables.pending_transfer ?? []).filter((r) => r.aircraft_id === ac.id && r.status === "pending");
        for (const r of rows) r.status = "cancelled";
        if (rows.length) this.writes.push({ who: this.whoName(who), table: "pending_transfer", op: "update", rows });
        return { data: rows.length > 0 };
      },
      // 0108: security invoker, raises 42501 unless the caller can edit the page's aircraft.
      confirm_scanned_document: (args, { who }) => {
        const page = (this.tables.page ?? []).find((p) => p.id === args.p_page);
        return page && editable({ target_aircraft: page.aircraft_id }, who) ? { data: null } : denied("Document not editable");
      },
      // 0112: security invoker; every row is pinned to p_aircraft and goes through the table's RLS.
      insert_records: (args, { who }) => {
        const table = String(args.p_table), aircraft = String(args.p_aircraft);
        const saved: Row[] = [];
        for (const raw of (Array.isArray(args.p_rows) ? args.p_rows : []) as Row[]) {
          if (raw.aircraft_id != null && raw.aircraft_id !== aircraft) return { error: { code: "P0001", message: "Wrong aircraft" }, status: 400 };
          const row: Row = { ...raw, aircraft_id: aircraft, id: raw.id ?? crypto.randomUUID() };
          const existing = (this.tables[table] ?? []).find((r) => r.id === row.id);
          if (existing) {
            if (existing.aircraft_id !== aircraft || !this.canRead(who, table, existing)) return denied("Record not editable");
            saved.push(existing);
            continue;
          }
          if (!this.canWrite(who, table, row, "insert")) return denied("Record not editable");
          this.insert(table, row);
          this.writes.push({ who: this.whoName(who), table, op: "insert", rows: [row] });
          saved.push(row);
        }
        return { data: { status: "ok", row: saved.length === 1 ? saved[0] : { added: saved.length, rows: saved } } };
      },
      // 0111: security invoker, raises 42501 unless the caller can edit p_aircraft; only that aircraft's pages move.
      change_pages: (args, { who }) => {
        if (!editable({ target_aircraft: args.p_aircraft }, who)) return denied("Aircraft not editable");
        const ids = new Set((args.p_ids as string[]) ?? []);
        const pages = (this.tables.page ?? []).filter((p) => p.aircraft_id === args.p_aircraft && ids.has(String(p.id)));
        if (args.p_action === "keep_both") {
          for (const p of pages) p.duplicate_of_page_id = null;
          if (pages.length) this.writes.push({ who: this.whoName(who), table: "page", op: "update", rows: pages });
          return { data: { status: "ok", row: pages[0] ?? null } };
        }
        this.tables.page = (this.tables.page ?? []).filter((p) => !pages.includes(p));
        if (pages.length) this.writes.push({ who: this.whoName(who), table: "page", op: "delete", rows: pages });
        return { data: { status: "ok", row: { deleted: pages.length } } };
      },
      // 0059/0225: security definer; the token is (re)claimed for the caller only, and a token bound to an
      // installation moves only to a caller sending that installation id (a provisional binding doesn't lock).
      register_device_token: (args, { who }) => {
        if (who.kind !== "user") return denied("not signed in");
        const rows = (this.tables.device_token ??= []);
        const existing = rows.find((r) => r.token === args.p_token);
        const installation = (args.p_installation as string | undefined) ?? null;
        const firm = Boolean(existing?.installation_id) && !existing?.binding_provisional;
        if (existing && firm && existing.installation_id !== installation && existing.user_id !== who.user.id)
          return denied("registered to another installation");
        const holder = existing?.user_id === who.user.id;
        const installation_id = installation ?? (holder ? (existing?.installation_id ?? null) : null);
        const binding_provisional = !existing
          ? false
          : holder
            ? Boolean(existing.binding_provisional)
            : !(firm && existing.installation_id === installation);
        const row: Row = {
          id: existing?.id ?? crypto.randomUUID(), user_id: who.user.id, token: args.p_token, platform: args.p_platform,
          installation_id, binding_provisional,
          // 0210: the device details; a call without them stores nulls, like the function's defaults.
          app_version: args.p_app_version ?? null, locale: args.p_locale ?? null, time_zone: args.p_time_zone ?? null,
        };
        if (existing) Object.assign(existing, row); else rows.push(row);
        this.writes.push({ who: this.whoName(who), table: "device_token", op: "upsert", rows: [row] });
        return { data: null };
      },
      // 0118: security definer; the item must be on p_aircraft, the caller an editor, and its uploader or the owner.
      stage_inbox_page: (args, { who }) => {
        const item = inboxItem(args, who);
        if (!item) return denied("Inbox item not found");
        item.rendered_pages = [...((item.rendered_pages as unknown[]) ?? []), args.p_page];
        this.writes.push({ who: this.whoName(who), table: "aircraft_inbox", op: "update", rows: [item] });
        return { data: item };
      },
      approve_aircraft_inbox: (args, { who }) => {
        const item = inboxItem(args, who);
        if (!item) return denied("Inbox item not found");
        if (item.state === "approved") return { data: item };
        if (item.updated_at !== args.p_base) return { error: { code: "40001", message: "Inbox changed; reload before approving" }, status: 409 };
        if (args.p_kind !== "unclassified") return { error: { code: "P0001", message: "fake: only an unclassified approval is modelled" }, status: 400 };
        Object.assign(item, { state: "approved" });
        this.writes.push({ who: this.whoName(who), table: "aircraft_inbox", op: "update", rows: [item] });
        return { data: item };
      },
      complete_inbox_analysis: (args, { who }) => {
        const item = inboxItem(args, who);
        if (!item) return denied("Inbox item not found");
        if (item.state === "approved" || item.updated_at !== args.p_base) return { error: { code: "40001", message: "Upload changed during analysis" }, status: 409 };
        Object.assign(item, { kind: args.p_kind, proposal: args.p_proposal, state: args.p_error == null ? "review" : "failed", processing_until: null });
        this.writes.push({ who: this.whoName(who), table: "aircraft_inbox", op: "update", rows: [item] });
        return { data: item };
      },
      // 0118: security invoker, owner only.
      import_aircraft_expenses: (args, { who }) => {
        const aircraft = String(args.p_aircraft);
        if (who.kind !== "user" || this.role(who.user.id, aircraft) !== "owner") return denied("Only the owner can manage finances");
        const rows = ((args.p_rows as Row[]) ?? []).map((r) => ({ ...r, aircraft_id: aircraft }));
        this.insert("aircraft_expense", ...rows);
        this.writes.push({ who: this.whoName(who), table: "aircraft_expense", op: "insert", rows });
        return { data: null };
      },
    };
  }

  /** Canned answers for outside services, by origin (a model, the email API). Every call is still logged in
   * `external`, so a refused caller that reaches one is caught. */
  stubs: Record<string, (req: Request) => Response | Promise<Response>> = {};

  install() {
    process.env.NEXT_PUBLIC_SUPABASE_URL = FAKE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON_KEY;
    process.env.SUPABASE_SECRET_KEY = SECRET_KEY;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => this.handle(input, init)) as typeof fetch;
  }

  uninstall() {
    globalThis.fetch = this.realFetch;
  }

  insert(table: string, ...rows: Row[]) {
    (this.tables[table] ??= []).push(...rows);
  }

  role(uid: string, aircraftId: string): Role | null {
    const ac = (this.tables.aircraft ?? []).find((a) => a.id === aircraftId);
    if (!ac) return null;
    if (ac.owner_id === uid) return "owner";
    const share = (this.tables.aircraft_share ?? []).find((s) => s.aircraft_id === aircraftId && s.user_id === uid);
    return share ? (share.role as Role) : null;
  }

  clearLogs() {
    this.writes = [];
    this.external = [];
    this.rpcCalls = [];
  }

  // ---------------------------------------------------------------- RLS approximation
  private aircraftOf(table: string, row: Row): string | null {
    if (table === "aircraft") return String(row.id);
    if (typeof row.aircraft_id === "string") return row.aircraft_id;
    if (table === "record_room_view" || table === "mechanic_link_view") {
      const parent = table === "record_room_view" ? "record_room" : "mechanic_link";
      const key = table === "record_room_view" ? "room_id" : "link_id";
      const p = (this.tables[parent] ?? []).find((r) => r.id === row[key]);
      return p ? String(p.aircraft_id) : null;
    }
    return null;
  }

  private canRead(who: Who, table: string, row: Row): boolean {
    if (who.kind === "service") return true;
    if (who.kind === "anon") return PUBLIC_READ.has(table);
    const uid = who.user.id;
    if (USER_COLUMN[table]) return row[USER_COLUMN[table]] === uid;
    if (table === "aircraft_share") return row.user_id === uid || this.role(uid, String(row.aircraft_id)) === "owner";
    const ac = this.aircraftOf(table, row);
    if (!ac) return PUBLIC_READ.has(table);
    const r = this.role(uid, ac);
    if (!r) return false;
    if (OWNER_ONLY.has(table)) return r === "owner";
    if (EDITOR_ONLY.has(table)) return r !== "viewer";
    if (table === "aircraft_inbox") return r !== "viewer" && (r === "owner" || row.created_by === uid);
    return true;
  }

  private canWrite(who: Who, table: string, row: Row, op: "insert" | "update" | "delete"): boolean {
    if (who.kind === "service") return true;
    if (who.kind === "anon") return false;
    const uid = who.user.id;
    if (table === "ai_consent" || table === "ai_consent_exemption") return false;
    if (USER_COLUMN[table]) return row[USER_COLUMN[table]] === uid;
    if (table === "aircraft") return op === "insert" ? row.owner_id === uid : this.role(uid, String(row.id)) === "owner";
    if (table === "aircraft_share") return this.role(uid, String(row.aircraft_id)) === "owner";
    const ac = this.aircraftOf(table, row);
    if (!ac) return false;
    const r = this.role(uid, ac);
    if (!r) return false;
    if (OWNER_ONLY.has(table)) return r === "owner";
    if (r === "viewer") return op === "insert" && VIEWER_INSERT.has(table);
    return true;
  }

  // ---------------------------------------------------------------- HTTP
  private who(headers: Headers): Who {
    const apikey = headers.get("apikey");
    const auth = headers.get("authorization") ?? "";
    const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
    const user = this.users.find((u) => u.token === token);
    if (user) return { kind: "user", user };
    if (apikey === SECRET_KEY || token === SECRET_KEY) return { kind: "service" };
    return { kind: "anon" };
  }

  private whoName(who: Who) {
    return who.kind === "user" ? `user:${who.user.email}` : who.kind;
  }

  async handle(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    if (url.origin !== FAKE_URL) {
      this.external.push(`${req.method} ${url.origin}${url.pathname}`);
      const stub = this.stubs[url.origin];
      return stub ? stub(req) : json({ error: "offline in tests" }, 503);
    }
    const who = this.who(req.headers);
    const path = url.pathname;
    if (path === "/auth/v1/user") {
      if (who.kind !== "user") return json({ code: 401, error_code: "bad_jwt", msg: "invalid JWT" }, 401);
      const u = who.user;
      return json({ id: u.id, aud: "authenticated", role: "authenticated", email: u.email, app_metadata: {}, user_metadata: {}, created_at: u.createdAt ?? "2025-01-01T00:00:00Z", last_sign_in_at: u.lastSignInAt ?? new Date().toISOString() });
    }
    if (path.startsWith("/auth/v1/admin/users/")) {
      if (who.kind !== "service") return json({ msg: "forbidden" }, 403);
      this.writes.push({ who: this.whoName(who), table: "auth.users", op: req.method, rows: [{ id: path.split("/").pop() }] });
      return json({});
    }
    if (path.startsWith("/storage/v1/")) return this.storage(req, url, who);
    if (path.startsWith("/rest/v1/rpc/")) {
      const fn = path.slice("/rest/v1/rpc/".length);
      const args = req.method === "GET" ? Object.fromEntries(url.searchParams) : ((await req.json().catch(() => ({}))) as Record<string, unknown>);
      this.rpcCalls.push({ who: this.whoName(who), fn, args });
      const h = this.rpc[fn];
      // An RPC the fake does not model is refused for everyone but the service role, as SECURITY DEFINER functions
      // re-check access; a route that needs one to succeed for a role has to say so with a handler.
      const r = h ? h(args, { who, db: this }) : who.kind === "service" ? { data: null } : { error: { code: "42501", message: `fake: rpc ${fn} not modelled` }, status: 403 };
      if (r.error) return json({ ...r.error, details: null, hint: null }, r.status ?? 400);
      return json(r.data ?? null);
    }
    if (path.startsWith("/rest/v1/")) return this.rest(req, url, who, path.slice("/rest/v1/".length));
    return json({ error: "fake: unknown path " + path }, 404);
  }

  private async rest(req: Request, url: URL, who: Who, table: string): Promise<Response> {
    const rows = (this.tables[table] ??= []);
    const filters = parseFilters(url.searchParams);
    const wantsObject = (req.headers.get("accept") ?? "").includes("vnd.pgrst.object");
    const prefer = req.headers.get("prefer") ?? "";
    const finish = (out: Row[], status = 200, total = out.length) => {
      const projected = out.map((r) => project(r, url.searchParams.get("select")));
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (/count=/.test(prefer)) headers["content-range"] = `0-${Math.max(0, projected.length - 1)}/${total}`;
      if (req.method === "HEAD") return new Response(null, { status, headers });
      if (wantsObject) {
        if (projected.length !== 1)
          return json({ code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `${projected.length} rows`, hint: null }, 406);
        return new Response(JSON.stringify(projected[0]), { status, headers });
      }
      if (/return=minimal/.test(prefer) && req.method !== "GET") return new Response(null, { status: 204, headers });
      return new Response(JSON.stringify(projected), { status, headers });
    };

    if (req.method === "GET" || req.method === "HEAD") {
      let out = rows.filter((r) => this.canRead(who, table, r) && filters(r));
      const total = out.length;
      out = orderAndPage(out, url.searchParams, req.headers.get("range"));
      return finish(out, 200, total);
    }
    if (req.method === "POST") {
      const body = await req.json().catch(() => null);
      const list = (Array.isArray(body) ? body : [body]).filter(Boolean) as Row[];
      const upsert = /resolution=(merge|ignore)-duplicates/.test(prefer);
      const conflictCols = (url.searchParams.get("on_conflict") ?? "id").split(",");
      const done: Row[] = [];
      for (const raw of list) {
        const row: Row = { id: raw.id ?? crypto.randomUUID(), ...raw };
        const existing = upsert ? rows.find((r) => conflictCols.every((c) => r[c] !== undefined && r[c] === row[c])) : undefined;
        if (existing) {
          if (!this.canRead(who, table, existing) || !this.canWrite(who, table, { ...existing, ...row }, "update"))
            return json({ code: "42501", message: `new row violates row-level security policy for table "${table}"`, details: null, hint: null }, 403);
          if (/merge-duplicates/.test(prefer)) Object.assign(existing, row);
          done.push(existing);
          continue;
        }
        if (!this.canWrite(who, table, row, "insert"))
          return json({ code: "42501", message: `new row violates row-level security policy for table "${table}"`, details: null, hint: null }, 403);
        rows.push(row);
        done.push(row);
      }
      if (done.length) this.writes.push({ who: this.whoName(who), table, op: "insert", rows: done });
      return finish(done, 201);
    }
    if (req.method === "PATCH") {
      const patch = ((await req.json().catch(() => null)) ?? {}) as Row;
      const hit = rows.filter((r) => filters(r) && this.canRead(who, table, r) && this.canWrite(who, table, r, "update"));
      for (const r of hit) Object.assign(r, patch);
      if (hit.length) this.writes.push({ who: this.whoName(who), table, op: "update", rows: hit });
      return finish(hit);
    }
    if (req.method === "DELETE") {
      const hit = rows.filter((r) => filters(r) && this.canRead(who, table, r) && this.canWrite(who, table, r, "delete"));
      this.tables[table] = rows.filter((r) => !hit.includes(r));
      if (hit.length) this.writes.push({ who: this.whoName(who), table, op: "delete", rows: hit });
      return finish(hit);
    }
    return json({ message: "fake: method" }, 405);
  }

  private async storage(req: Request, url: URL, who: Who): Promise<Response> {
    // Object paths: /storage/v1/object/{bucket}/{path}, /object/sign/{bucket}/{path}, /object/upload/sign/{bucket}/{path}.
    const parts = url.pathname.split("/").slice(3); // after /storage/v1
    const aircraftOfPath = (p: string) => p.split("/")[0];
    const allowed = (p: string, write: boolean) => {
      if (who.kind === "service") return true;
      if (who.kind === "anon") return false;
      const r = this.role(who.user.id, aircraftOfPath(p));
      return write ? r === "owner" || r === "editor" : !!r;
    };
    if (parts[0] !== "object") return json({ message: "fake: storage path" }, 404);
    if (parts[1] === "sign" || (parts[1] === "upload" && parts[2] === "sign")) {
      const p = parts.slice(parts[1] === "sign" ? 3 : 4).join("/");
      if (!allowed(p, parts[1] === "upload")) return json({ statusCode: "403", error: "Unauthorized", message: "denied" }, 400);
      if (parts[1] === "upload") this.writes.push({ who: this.whoName(who), table: "storage.objects", op: "sign-upload", rows: [{ path: p }] });
      return json({ signedURL: `/object/sign/x/${p}?token=t`, signedUrl: `${FAKE_URL}/storage/v1/object/sign/x/${p}?token=t`, url: `/object/upload/sign/x/${p}?token=t`, token: "t" });
    }
    if (req.method === "DELETE") {
      const body = (await req.json().catch(() => ({}))) as { prefixes?: string[] };
      const gone = (body.prefixes ?? []).filter((p) => allowed(p, true));
      gone.forEach((p) => this.blobs.delete(p));
      if (gone.length) this.writes.push({ who: this.whoName(who), table: "storage.objects", op: "delete", rows: gone.map((path) => ({ path })) });
      return json(gone.map((name) => ({ name })));
    }
    if (parts[1] === "list") {
      // POST /object/list/{bucket} { prefix, search }: the stored files directly under prefix, with their size
      // (lib/storage blobSize reads it), filtered by the caller's access like a read.
      const body = (await req.json().catch(() => ({}))) as { prefix?: string; search?: string };
      const dir = (body.prefix ?? "").replace(/\/$/, "");
      const files = [...this.blobs.entries()]
        .filter(([p]) => p.slice(0, p.lastIndexOf("/")) === dir && allowed(p, false))
        .map(([p, b]) => ({ name: p.slice(p.lastIndexOf("/") + 1), metadata: { size: b.length } }))
        .filter((f) => !body.search || f.name.startsWith(body.search));
      return json(files);
    }
    const p = parts.slice(2).join("/");
    if (req.method === "GET" || req.method === "HEAD") {
      const b = allowed(p, false) ? this.blobs.get(p) : undefined;
      if (!b) return json({ statusCode: "404", error: "not_found", message: "Object not found" }, 400);
      return new Response(b as BodyInit, { status: 200, headers: { "content-type": "application/octet-stream", "content-length": String(b.length) } });
    }
    if (!allowed(p, true)) return json({ statusCode: "403", error: "Unauthorized", message: "denied" }, 400);
    this.blobs.set(p, new Uint8Array(await req.arrayBuffer()));
    this.writes.push({ who: this.whoName(who), table: "storage.objects", op: "put", rows: [{ path: p }] });
    return json({ Key: p, Id: p });
  }
}

function denied(message: string): RpcResult {
  return { error: { code: "42501", message }, status: 403 };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);

function parseFilters(params: URLSearchParams): (r: Row) => boolean {
  const preds: ((r: Row) => boolean)[] = [];
  for (const [key, value] of params) {
    if (RESERVED.has(key) || key.includes(".")) continue; // embedded-resource filters are not modelled
    if (key === "or" || key === "and") {
      const inner = splitTop(value.replace(/^\(|\)$/g, "")).map((c) => {
        const i = c.indexOf(".");
        return cond(c.slice(0, i), c.slice(i + 1));
      });
      preds.push(key === "or" ? (r) => inner.some((p) => p(r)) : (r) => inner.every((p) => p(r)));
      continue;
    }
    preds.push(cond(key, value));
  }
  return (r) => preds.every((p) => p(r));
}

function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function cond(col: string, expr: string): (r: Row) => boolean {
  let negate = false;
  if (expr.startsWith("not.")) { negate = true; expr = expr.slice(4); }
  const i = expr.indexOf(".");
  const op = expr.slice(0, i), raw = expr.slice(i + 1);
  // URLSearchParams already decoded the value; a literal % (an ilike wildcard) must survive.
  const val = raw.replace(/^"|"$/g, "");
  const str = (v: unknown) => (v === null || v === undefined ? null : typeof v === "object" ? JSON.stringify(v) : String(v));
  const cmp = (a: unknown, b: string) => {
    const n = Number(a), m = Number(b);
    return !Number.isNaN(n) && !Number.isNaN(m) && a !== null && a !== "" ? n - m : String(a ?? "").localeCompare(b);
  };
  let p: (r: Row) => boolean;
  switch (op) {
    case "eq": p = (r) => str(r[col]) === val; break;
    case "neq": p = (r) => str(r[col]) !== val; break;
    case "gt": p = (r) => r[col] != null && cmp(r[col], val) > 0; break;
    case "gte": p = (r) => r[col] != null && cmp(r[col], val) >= 0; break;
    case "lt": p = (r) => r[col] != null && cmp(r[col], val) < 0; break;
    case "lte": p = (r) => r[col] != null && cmp(r[col], val) <= 0; break;
    case "in": {
      const set = new Set(splitTop(val.replace(/^\(|\)$/g, "")).map((v) => v.replace(/^"|"$/g, "")));
      p = (r) => set.has(str(r[col]) ?? "\u0000");
      break;
    }
    case "is": p = (r) => (val === "null" ? r[col] == null : val === "true" ? r[col] === true : val === "false" ? r[col] === false : true); break;
    case "like": case "ilike": {
      const re = new RegExp("^" + val.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/[%*]/g, ".*") + "$", op === "ilike" ? "i" : "");
      p = (r) => re.test(String(r[col] ?? ""));
      break;
    }
    default: p = () => true; // cs/ov/fts and friends: not modelled, RLS still applies
  }
  return negate ? (r) => !p(r) : p;
}

function orderAndPage(rows: Row[], params: URLSearchParams, range: string | null): Row[] {
  const out = [...rows];
  const order = params.get("order");
  if (order) {
    const keys = order.split(",").map((o) => { const [c, dir] = o.split("."); return { c, desc: dir === "desc" }; });
    out.sort((a, b) => {
      for (const k of keys) {
        const x = a[k.c], y = b[k.c];
        if (x === y) continue;
        const d = String(x ?? "") < String(y ?? "") ? -1 : 1;
        return k.desc ? -d : d;
      }
      return 0;
    });
  }
  const offset = Number(params.get("offset") ?? (range ? range.split("-")[0] : 0)) || 0;
  const limit = params.get("limit") ? Number(params.get("limit")) : range ? Number(range.split("-")[1]) - offset + 1 : Infinity;
  return out.slice(offset, offset + limit);
}

/** Only the requested top-level columns; an embed `x(...)` is answered from a column of that name if seeded. */
function project(row: Row, select: string | null): Row {
  if (!select || select === "*" || select.includes("*")) return { ...row };
  const out: Row = {};
  for (const part of splitTop(select.replace(/\s+/g, ""))) {
    const name = part.replace(/\(.*$/, "");
    const [alias, col] = name.includes(":") ? name.split(":") : [name, name];
    const key = col.replace(/!.*$/, "");
    out[alias] = row[key] ?? (part.includes("(") ? null : row[key]);
  }
  return out;
}
