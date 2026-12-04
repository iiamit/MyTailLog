// The tenants the HTTP authorization matrix runs as (TST-02): aircraft A belongs to the owner and is shared with an
// editor and a viewer; the outsider owns aircraft B and nothing on A. Every row and file on A carries "CANARY" text
// and an A-prefixed id, so a response that leaks A's data to someone without access is caught by a string search.
import { createHash } from "node:crypto";
import { FakeSupabase, type FakeUser, type Row } from "./fake-supabase";

export const A = "a0000000-0000-4000-8000-000000000001";
export const B = "b0000000-0000-4000-8000-000000000001";
const aid = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const bid = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const USERS = {
  owner: { id: "00000000-0000-4000-8000-00000000000a", email: "owner@example.test", token: "tok-owner" },
  editor: { id: "00000000-0000-4000-8000-00000000000e", email: "editor@example.test", token: "tok-editor" },
  viewer: { id: "00000000-0000-4000-8000-00000000000f", email: "viewer@example.test", token: "tok-viewer" },
  outsider: { id: "00000000-0000-4000-8000-00000000000c", email: "outsider@example.test", token: "tok-outsider" },
  admin: { id: "00000000-0000-4000-8000-0000000000ad", email: "admin@example.test", token: "tok-admin", isAdmin: true },
} satisfies Record<string, FakeUser>;

/** Ids of A's rows, by the route parameter that names them. */
export const IDS = {
  logbook: aid(10), page: aid(11), entry: aid(12), document: aid(13), squawk: aid(14), photo: aid(15), gap: aid(16),
  room: aid(17), link: aid(18), expense: aid(19), inbox: aid(20), component: aid(21), observation: aid(22),
  visit: aid(23), item: aid(24), notification: aid(25), mutation: aid(26), batch: aid(27), roomView: aid(28),
  hours: aid(29), oil: aid(30), challenge: aid(31), feed: aid(32),
};
/** The token of A's calendar feed (0150), whose row is revoked: the feed must answer it like an unknown token. */
export const FEED_TOKEN = "CanaryRevokedFeedToken_0123456789abcdefghij";
/** Each signed-in user's own signing certificate (signing_credential is private to its user). */
export const CREDENTIAL: Record<string, string> = {
  owner: aid(50), editor: aid(51), viewer: aid(52), outsider: bid(50), admin: aid(53),
};
/** B's twins, for the cross-aircraft runs (the outsider's own aircraft id with A's child ids, and the reverse). */
export const B_IDS = { logbook: bid(10), page: bid(11), entry: bid(12), document: bid(13), squawk: bid(14), photo: bid(15) };

/** OAuth callers: the owner with a grant on A; the outsider with an account-wide grant (covers only B); the editor
 * with a grant row on A it does not own (live ownership refuses it); the owner again with the grant revoked. */
export const OAUTH = { owner: USERS.owner, outsider: USERS.outsider, editor: USERS.editor, revoked: USERS.owner };
export const OAUTH_TOKEN = { owner: "oauth-at-owner", outsider: "oauth-at-outsider", editor: "oauth-at-editor", revoked: "oauth-at-revoked" };

export const CANARY = "CANARY";
export const BLOB = new TextEncoder().encode("CANARY-BLOB-BYTES");

const NOW = "2026-11-01T00:00:00Z";

export function buildWorld(): FakeSupabase {
  const db = new FakeSupabase();
  db.users = Object.values(USERS);
  for (const user of db.users) db.insert("ai_consent", { user_id: user.id, provider: "openai", version: "2026-12-04", revoked_at: null });
  const { owner, editor, viewer, outsider, admin } = USERS;
  const c = (what: string) => `${CANARY}-A ${what}`;
  const onA = (row: Row): Row => ({ aircraft_id: A, created_at: NOW, updated_at: NOW, ...row });

  db.insert("aircraft",
    { id: A, owner_id: owner.id, tail_number: "N1CANARY", make: c("make"), model: "172N", year: 1978, serial_number: c("serial"), engine_serials: [], prop_serials: [], created_at: NOW, updated_at: NOW },
    { id: B, owner_id: outsider.id, tail_number: "N2OTHER", make: "Piper", model: "PA-28", year: 1980, created_at: NOW, updated_at: NOW });
  db.insert("aircraft_share",
    { id: aid(2), aircraft_id: A, user_id: editor.id, role: "editor", created_at: NOW },
    { id: aid(3), aircraft_id: A, user_id: viewer.id, role: "viewer", created_at: NOW });
  db.insert("profile",
    { id: owner.id, display_name: `${CANARY}-ME owner`, full_name: "Owner Pilot", email: owner.email, time_zone: "UTC", is_admin: false },
    { id: editor.id, display_name: "Editor", full_name: "Editor Mechanic", email: editor.email, is_admin: false },
    { id: viewer.id, display_name: "Viewer", full_name: "Viewer Mechanic", email: viewer.email, is_admin: false },
    { id: outsider.id, display_name: "Outsider", full_name: "Outsider Mechanic", email: outsider.email, is_admin: false },
    { id: admin.id, display_name: "Admin", email: admin.email, is_admin: true });
  for (const [who, id] of Object.entries(CREDENTIAL))
    db.insert("signing_credential", { id, user_id: USERS[who as keyof typeof USERS].id, kind: "mechanic", certificate_number: "A&P 1234567", rating: "airframe,powerplant" });

  db.insert("logbook", onA({ id: IDS.logbook, type: "airframe", title: c("logbook"), sort_order: 0 }),
    { id: B_IDS.logbook, aircraft_id: B, type: "airframe", title: "B logbook" });
  db.insert("scan_batch", onA({ id: IDS.batch, logbook_id: IDS.logbook, source: "upload", expected_pages: 1, created_by: owner.id }));
  db.insert("page", onA({ id: IDS.page, logbook_id: IDS.logbook, batch_id: IDS.batch, page_sequence: 1, storage_path: `${A}/pages/p1.jpg`, status: "confirmed", raw_text: c("page text") }),
    { id: B_IDS.page, aircraft_id: B, logbook_id: B_IDS.logbook, page_sequence: 1, storage_path: `${B}/pages/p1.jpg`, status: "confirmed" });
  db.insert("log_entry", onA({ id: IDS.entry, logbook_id: IDS.logbook, page_id: IDS.page, entry_date: "2020-05-01", tach: 1200, raw_text: c("entry"), trust: "confirmed", authored_signed_at: NOW, signer_name: c("signer") }),
    { id: B_IDS.entry, aircraft_id: B, logbook_id: B_IDS.logbook, page_id: B_IDS.page, entry_date: "2020-05-01", trust: "confirmed", authored_signed_at: NOW });
  db.insert("document", onA({ id: IDS.document, title: c("document"), kind: "other", storage_path: `${A}/docs/d1.pdf`, mime_type: "application/pdf", file_name: c("file") }),
    { id: B_IDS.document, aircraft_id: B, title: "B doc", storage_path: `${B}/docs/d1.pdf`, mime_type: "application/pdf" });
  db.insert("squawk", onA({ id: IDS.squawk, description: c("squawk"), severity: "medium", status: "open", reported_by: owner.id, reported_at: NOW }),
    { id: B_IDS.squawk, aircraft_id: B, description: "B squawk", status: "open", reported_by: outsider.id });
  db.insert("squawk_photo", onA({ id: IDS.photo, squawk_id: IDS.squawk, storage_path: `${A}/squawks/sp1.jpg`, thumbnail_path: `${A}/squawks/sp1-t.jpg`, created_by: owner.id }),
    { id: B_IDS.photo, aircraft_id: B, squawk_id: B_IDS.squawk, storage_path: `${B}/squawks/sp1.jpg`, created_by: outsider.id });
  db.insert("logbook_gap", onA({ id: IDS.gap, logbook_id: IDS.logbook, start_date: "2010-01-01", end_date: "2012-01-01", status: "open", note: c("gap note") }));
  db.insert("record_room", onA({ id: IDS.room, label: c("room"), token_enc: "v1:x", logbook_ids: [IDS.logbook], expires_at: "2027-12-01T00:00:00Z", revoked_at: null, created_by: owner.id, map_window: "whole_life", include_summary: true, include_scans: true, include_dossier: true, include_squawks: true, include_reporters: true, include_gaps_note: true }));
  db.insert("record_room_view", { id: IDS.roomView, room_id: IDS.room, session_key: c("session"), section: "map", created_at: NOW });
  db.insert("mechanic_link", onA({ id: IDS.link, label: c("link"), token_enc: "v1:x", created_by: owner.id, expires_at: "2027-12-01T00:00:00Z", revoked_at: null }));
  db.insert("aircraft_expense", onA({ id: IDS.expense, date: "2026-10-01", currency: "USD", amount_minor: 12345, category: "fuel", cost_type: "variable", basis: "actual", vendor: c("vendor") }));
  db.insert("aircraft_inbox", onA({ id: IDS.inbox, created_by: owner.id, storage_path: `${A}/inbox/i1.pdf`, mime_type: "application/pdf", file_name: c("invoice.pdf"), status: "uploaded", size_bytes: 17, sha256: "0".repeat(64), version: 1 }));
  db.insert("component", onA({ id: IDS.component, kind: "engine", component_kind: "engine", category: "engine", name: "Lycoming O-320 engine", position: "single", serial_number: c("engine serial"), make: "Lycoming", model: "O-320" }));
  db.insert("engine_observation", onA({ id: IDS.observation, component_id: IDS.component, event_date: "2020-01-01", kind: "compression", notes: c("observation"), readings: [], cylinders: [] }));
  db.insert("maintenance_item", onA({ id: IDS.item, kind: "annual", name: c("item"), interval_months: 12, last_done_date: "2026-01-01" }));
  db.insert("planned_visit", onA({ id: IDS.visit, title: c("visit"), planned_date: "2026-12-01", status: "planned", created_by: owner.id }));
  db.insert("hours_reading", onA({ id: IDS.hours, reading_date: "2026-10-01", tach: 1300, hobbs: 1500, source: "manual", note: c("hours") }));
  db.insert("oil_analysis_sample", onA({ id: IDS.oil, sample_date: "2026-10-01", lab: c("lab") }));
  db.insert("notification", { id: IDS.notification, user_id: owner.id, aircraft_id: A, title: `${CANARY}-ME notification`, body: c("body"), created_at: NOW, read_at: null, kind: "due" });
  db.insert("sync_mutation", { id: IDS.mutation, user_id: owner.id, aircraft_id: A, type: "squawk.update", status: "conflict", request: { id: IDS.mutation, type: "squawk.update", aircraftId: A, payload: { id: IDS.squawk, description: c("mutation") } }, response: { status: "conflict", theirs: { description: c("theirs") } }, resolved_at: null, created_at: NOW });
  db.insert("change_log", { id: 1, aircraft_id: A, table_name: "squawk", row_id: IDS.squawk, op: "update", created_at: NOW });
  db.insert("device_token", { id: aid(40), user_id: owner.id, token: `${CANARY}-ME-device`, platform: "ios" });
  db.insert("calendar_feed", onA({ id: IDS.feed, created_by: owner.id, token_hash: createHash("sha256").update(FEED_TOKEN).digest("hex"), revoked_at: NOW, last_fetched_at: null }));

  // Third-party API (0033, 0040): OAuth access tokens as oidc-provider stores them, and the grants behind them.
  const now = Math.floor(Date.now() / 1000);
  const scopes = ["airworthiness:read", "aircraft:read", "equipment:read", "hours:read", "hours:write", "oil:read", "weightbalance:read"];
  const token = (jti: string, accountId: string, clientId: string) =>
    db.insert("oidc_payloads", { id: jti, type: "AccessToken", expires_at: null, consumed_at: null,
      payload: { jti, kind: "AccessToken", accountId, clientId, scope: scopes.join(" "), iat: now, exp: now + 3600, gty: "authorization_code", grantId: `grant-${jti}` } });
  for (const [jti, user] of Object.entries(OAUTH)) {
    const clientId = `client-${jti}`;
    db.insert("oauth_client", { id: clientId, client_id: clientId, owner_id: admin.id, name: "Test app", redirect_uris: ["https://app.example/cb"], scopes, is_confidential: false });
    token(OAUTH_TOKEN[jti as keyof typeof OAUTH], user.id, clientId);
    if (jti === "outsider") db.insert("oauth_account_grant", { id: `ag-${jti}`, account_id: user.id, client_id: clientId, scopes, revoked_at: null });
    else db.insert("oauth_aircraft_grant", { id: `g-${jti}`, account_id: user.id, client_id: clientId, aircraft_id: A, scopes, revoked_at: jti === "revoked" ? NOW : null });
  }

  // Outside services the allowed callers reach: a model (the OpenAI Responses API, the shared provider here), the
  // email API, and the AI budget ledger and backup schedule a few routes read first.
  db.insert("app_setting", { key: "shared_ai_provider", value: "openai" });
  db.rpc.reserve_ai_call_v2 = (_args, { who }) => (who.kind === "service" ? { data: "reservation-1" } : { error: { code: "42501", message: "denied" }, status: 403 });
  db.rpc.my_backup_destinations = (_args, { who }) =>
    ({ data: who.kind === "user" && who.user.id === owner.id ? [{ provider: "gdrive", connected: true, frequency: "monthly", day_of_month: 1, last_run_at: null }] : [] });
  db.stubs["https://api.openai.com"] = () => modelReply(MODEL_TEXT);
  db.stubs["https://registry.faa.gov"] = () => new Response('<td data-label="Manufacturer Name">CESSNA</td><td data-label="Model">172N</td><td data-label="Serial Number">17270001</td>', { status: 200, headers: { "content-type": "text/html" } });
  db.stubs["https://api.resend.com"] = () => new Response(JSON.stringify({ id: "email-1" }), { status: 200, headers: { "content-type": "application/json" } });

  for (const p of [`${A}/pages/p1.jpg`, `${A}/docs/d1.pdf`, `${A}/squawks/sp1.jpg`, `${A}/squawks/sp1-t.jpg`, `${A}/inbox/i1.pdf`]) db.blobs.set(p, BLOB);
  // Document reads use editor-checked RPCs; SQL lease/transaction semantics are tested against Postgres.
  db.insert("document_analysis", onA({ id: aid(33), source_document_id: IDS.document, source_document_ids: [IDS.document], revision: 1, state: "ready", result: { findings: [] }, reviewed_findings: {} }));
  const analysisAccess = (uid: string, aircraft: unknown) => ["owner", "editor"].includes(db.role(uid, String(aircraft)) ?? "");
  db.rpc.queue_document_analysis = (args, { who }) => {
    const doc = db.tables.document.find(d => d.id === args.p_document);
    if (!doc || who.kind !== "user" || !analysisAccess(who.user.id, doc.aircraft_id)) return { error: { code: "42501", message: "Not an aircraft editor" }, status: 403 };
    return { data: { id: aid(33), aircraft_id: doc.aircraft_id, state: "cancelled", revision: 1 } };
  };
  db.rpc.review_document_analysis = (args, { who }) => {
    const read = db.tables.document_analysis.find(a => a.id === args.p_id);
    if (!read || who.kind !== "user" || !analysisAccess(who.user.id, read.aircraft_id)) return { error: { code: "42501", message: "Not an aircraft editor" }, status: 403 };
    return { data: read };
  };
  return db;
}

/** One model answer every AI route can parse: no findings, except one dated oil sample (the oil import refuses an
 * empty report). */
const MODEL_TEXT = JSON.stringify({ answer: "No matching entries.", citations: [], events: [], proposals: [], items: [], equipment: [], samples: [{ sample_date: "2026-09-01", elements_ppm: { iron: 10 } }], entries: [], mapping: {} });
function modelReply(text: string) {
  return new Response(JSON.stringify({ model: "fake-model", output: [{ type: "message", content: [{ type: "output_text", text }] }], usage: { input_tokens: 10, output_tokens: 5 } }),
    { status: 200, headers: { "content-type": "application/json" } });
}

/** Ids that belong to A or to the owner personally: any of them in a response, unless the request named it, is a leak. */
export function secretIds(): string[] {
  return [...Object.values(IDS), USERS.owner.id];
}
