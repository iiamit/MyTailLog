// The HTTP authorization matrix (TST-02, OWASP API1/BOLA): one row per route file and exported method under
// src/app/api. api-authz-matrix.test.ts fails when a route or method has no row, or a row names a route that no
// longer exists, so a new endpoint cannot ship without saying who may call it.
//
// gate:
//   aircraft   scoped to aircraft A (or a child of A): anonymous 401; the outsider 403/404; roles below `min` 403/404;
//              `min` and above succeed (2xx, unless the row's `allow` says otherwise and why).
//   owner-row  a row that belongs to the owner personally (a notification, a sync conflict): only the owner passes.
//   signed-in  any signed-in user, acting on their own account; A's data reaches only A's viewers and up.
//   cron       Bearer CRON_SECRET only; every user session is refused.
//   oauth      /api/v1 resource server: an OAuth access token only; a first-party session token is refused.
//   admin      profile.is_admin only; everyone else gets 401/404.
//   public     no session needed by design (`why` says what protects it); still must not leak A's data or write.
import { IDS, CREDENTIAL, FEED_TOKEN } from "./authz-world";

export type Level = "viewer" | "editor" | "owner";
export type Gate = "aircraft" | "owner-row" | "signed-in" | "cron" | "oauth" | "admin" | "public";
/** Where the request points: A in the normal runs, the outsider's own aircraft B in the cross-aircraft run. */
export type Target = { aircraft: string; ids: typeof IDS };
export type Body =
  | { json: unknown }
  | { form: Record<string, string | { bytes: Uint8Array; type: string; name: string }> }
  | { raw: string; type: string };

export type MatrixRow = {
  gate: Gate;
  min?: Level;
  query?: (t: Target) => string;
  /** Request body; `caller` is the user key making the request ("outsider" for the cross-aircraft run). */
  body?: (t: Target, caller: string) => Body;
  /** Status for an anonymous caller (default 401). */
  anon?: number;
  /** "empty": the outsider gets a 2xx with nothing of A's in it (an RLS-filtered list) instead of 403/404. */
  outsider?: "deny" | "empty";
  /** Statuses that count as "refused" for roles below `min` (default 403 and 404). */
  deny?: number[];
  /** A caller at or above `min` must get a 2xx (the success path ran). List other statuses here only with a `why`:
   * an outside dependency the tests cannot reach, or a documented business refusal after the gate. */
  allow?: number[];
  /** Cross-aircraft run: the outsider calls with their own aircraft B and A's child ids (default: when the route
   * has a child id in its path). Expected refusal statuses. */
  cross?: number[] | false;
  /** public only: the status every caller (anonymous and the outsider) must get. */
  status?: number;
  why?: string;
};

const json = (v: unknown): Body => ({ json: v });
/** A real 4x3 JPEG: the image guard decodes uploads, so a header-only stub would be refused before the write. */
const JPEG_B64 = "/9j/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAADAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKAAD//Z";
const jpeg = () => ({ bytes: new Uint8Array(Buffer.from(JPEG_B64, "base64")), type: "image/jpeg", name: "p.jpg" });
const pdf = () => ({ bytes: new TextEncoder().encode("%PDF-1.4\n%%EOF\n"), type: "application/pdf", name: "d.pdf" });
const csv = (text: string) => ({ bytes: new TextEncoder().encode(text), type: "text/csv", name: "x.csv" });
const NEW_ID = "c0000000-0000-4000-8000-000000000001";
/** The seeded rows' updated_at, the optimistic-concurrency base the edit routes compare. */
const BASE = "2026-11-01T00:00:00Z";
/** A child id from another aircraft matches no row under this one: refused as missing or stale. The owner gets a
 * 2xx with the same body, so a 409 here can only come from the aircraft filter. */
const STALE = [403, 404, 409];
/** The engine lookup is filtered by aircraft, so another aircraft's engine reads as "not an engine" (400), where the
 * owner's identical request succeeds. */
const ENGINE_CROSS = "cross: a foreign engine id fails the aircraft-filtered engine lookup (400)";
const compression = (t: Target, id: string) => ({ id, component_id: t.ids.component, kind: "compression", event_date: "2026-01-01", readings: [{ cylinder: 1, psi: 72, reference: 80 }] });
/** A complete sign request for a mechanic's general entry on the target aircraft (lib/entry-signing-challenge). */
const signRequest = (t: Target, caller: string) => ({
  p_id: NEW_ID, p_aircraft_id: t.aircraft, p_logbook_id: t.ids.logbook, p_template_id: "general", p_template_version: 1,
  p_entry_date: "2026-10-01", p_hobbs: null, p_tach: 1300, p_airframe: null,
  p_work: "Replaced the left brake pads per the maintenance manual.", p_answers: { work: "Replaced the left brake pads per the maintenance manual." },
  p_credential_id: CREDENTIAL[caller] ?? CREDENTIAL.outsider, p_performed_by: "Someone Else", p_supersedes_entry_id: null, p_attested: true,
});

export const MATRIX: Record<string, MatrixRow> = {
  // ---------------------------------------------------------------- account and me/*
  "POST /api/account/delete": {
    gate: "signed-in", body: () => json({ confirm: "delete" }), allow: [200, 409],
    why: "deletes only the caller's own account; the owner's and outsider's aircraft hold signed entries, which block deletion (409); the editor and viewer are deleted and must not touch the owner's rows",
  },
  "GET /api/me/notifications": { gate: "signed-in" },
  "POST /api/me/notifications/[id]": { gate: "owner-row", body: () => json({ read: true }) },
  "POST /api/me/notifications/[id]/action": { gate: "owner-row", body: () => json({ actionId: "later" }) },
  "GET /api/me/fleet": { gate: "signed-in", why: "verdicts of the aircraft the caller can already see (RLS)" },
  "GET /api/hangar/summary": { gate: "signed-in", why: "the Hangar status of the aircraft the caller can already see (RLS, Bearer session)" },
  "GET /api/settings/ai-consent": { gate: "signed-in" },
  "PUT /api/settings/ai-consent": { gate: "signed-in", allow: [200, 409], why: "permission is bound to the authenticated user; a form from another account returns 409 without writing", body: () => json({ userId: "00000000-0000-4000-8000-00000000000a", version: "2026-12-04", providers: ["anthropic", "openai"], granted: false }) },
  "GET /api/me/preferences": { gate: "signed-in" },
  "PATCH /api/me/preferences": { gate: "signed-in", body: () => json({ notify_due: true }) },
  "POST /api/me/reminders/test": { gate: "signed-in", why: "sends to the caller's own devices" },
  "POST /api/push": { gate: "signed-in", body: () => json({ token: "device-token-new", platform: "ios" }) },
  "DELETE /api/push": { gate: "owner-row", body: () => json({ token: "CANARY-ME-device", platform: "ios" }), why: "only the account that registered a device token can remove it" },
  "POST /api/push/test": { gate: "signed-in", why: "sends to the caller's own devices" },
  "POST /api/growth/heard-about": { gate: "signed-in", body: () => json({ answer: "reddit" }) },
  "POST /api/growth/install-source": { gate: "signed-in", body: () => json({ store: "play", utm_source: "aso", utm_campaign: "launch" }), why: "the caller's own profile row only" },
  "POST /api/growth/summary": { gate: "signed-in", body: () => json({ event: "summary_shared" }) },
  "GET /api/registry": { gate: "signed-in", query: () => "?tail=N12345", why: "public FAA registry lookup for signed-in users (answered by a local stub)" },
  "POST /api/aircraft/enroll": { gate: "signed-in", body: () => json({ id: NEW_ID, tail_number: "N99999" }), why: "creates an aircraft the caller owns" },
  "POST /api/signed-entries/challenge": {
    gate: "aircraft", min: "editor", deny: [403], body: (t, caller) => json(signRequest(t, caller)), cross: [400],
    why: "a signing code is issued only to an editor of the entry's aircraft; cross: the outsider's own aircraft with A's logbook is refused by the logbook filter (400), where the owner's identical request succeeds",
  },
  "POST /api/myflightbook/sync": {
    gate: "signed-in", allow: [400],
    why: "pulls the caller's own MyFlightBook connection; none is seeded, so it stops before any outside call (400); the aircraft it would match are the caller's RLS-scoped list",
  },

  // ---------------------------------------------------------------- sync
  "GET /api/sync/access": { gate: "signed-in", why: "lists the caller's own aircraft and roles" },
  "GET /api/sync/v2/access": { gate: "signed-in", why: "lists the caller's own aircraft and roles" },
  "GET /api/sync/pull": { gate: "signed-in", why: "change feed filtered by RLS to the caller's aircraft" },
  "GET /api/sync/v2/pull": { gate: "signed-in", why: "change feed filtered by RLS to the caller's aircraft" },
  "POST /api/sync/push": {
    gate: "aircraft", min: "editor", deny: [200, 403, 404],
    body: (t) => json({ mutations: [{ id: NEW_ID, type: "squawk.update", aircraftId: t.aircraft, base: "2026-11-01T00:00:00Z", payload: { id: t.ids.squawk, description: "changed" } }] }),
    why: "per-mutation refusal (200 with error results) for non-editors; the matrix asserts nothing on A was written",
  },
  "POST /api/sync/v2/push": {
    gate: "aircraft", min: "editor", deny: [200, 403, 404],
    body: (t) => json({ mutations: [{ id: NEW_ID, type: "squawk.update", aircraftId: t.aircraft, base: "2026-11-01T00:00:00Z", payload: { id: t.ids.squawk, description: "changed" } }] }),
    why: "per-mutation refusal (200 with error results) for non-editors; the matrix asserts nothing on A was written",
  },
  "GET /api/sync/v2/conflicts": { gate: "signed-in", why: "the caller's own conflict receipts" },
  "POST /api/sync/v2/conflicts/[mutationId]": { gate: "owner-row", body: () => json({ resolution: "discard" }) },

  // ---------------------------------------------------------------- aircraft: read
  "GET /api/aircraft/[id]/status": { gate: "aircraft", min: "viewer" },
  "GET /api/aircraft/[id]/summary": { gate: "aircraft", min: "viewer", query: () => "?format=json" },
  "GET /api/aircraft/[id]/dossier": { gate: "aircraft", min: "viewer" },
  "GET /api/aircraft/[id]/map": { gate: "aircraft", min: "viewer" },
  "GET /api/aircraft/[id]/visits": { gate: "aircraft", min: "viewer" },
  "GET /api/aircraft/[id]/rail": { gate: "aircraft", min: "viewer" },
  "GET /api/aircraft/[id]/time-checks": { gate: "aircraft", min: "viewer" },
  "GET /api/aircraft/[id]/providers/proposals": { gate: "aircraft", min: "viewer" },
  "GET /api/aircraft/[id]/reading-queue": { gate: "aircraft", min: "viewer" },
  "GET /api/aircraft/[id]/export": { gate: "aircraft", min: "viewer", query: () => "?type=entries" },
  "GET /api/aircraft/[id]/first-read": { gate: "aircraft", min: "viewer", query: (t) => `?logbookId=${t.ids.logbook}` },
  "GET /api/aircraft/[id]/gaps/[gapId]/evidence": { gate: "aircraft", min: "viewer" },
  "GET /api/aircraft/[id]/annual-packet": { gate: "aircraft", min: "viewer", query: () => "?format=json" },
  "GET /api/aircraft/[id]/handoff": { gate: "aircraft", min: "viewer", query: () => "?audience=buyer" },
  "POST /api/aircraft/[id]/annual-packet": { gate: "aircraft", min: "viewer", body: () => json({ format: "zip", pageIds: [], documentIds: [] }) },
  "POST /api/aircraft/[id]/plan": { gate: "aircraft", min: "viewer", body: () => json({ date: "2027-03-01" }) },
  "GET /api/aircraft/[id]/engine-history": { gate: "aircraft", min: "viewer" },
  "GET /api/aircraft/[id]/squawk-photos/[photoId]": { gate: "aircraft", min: "viewer" },
  "GET /api/aircraft/[id]/blob": { gate: "aircraft", min: "viewer", query: (t) => `?path=${encodeURIComponent(`${t.aircraft}/pages/p1.jpg`)}`, cross: [400, 403, 404] },
  "GET /api/aircraft/[id]/mechanic-links": { gate: "aircraft", min: "editor", outsider: "empty", deny: [200, 403, 404], why: "RLS (mlink_manage) returns an empty list to viewers and strangers" },
  "GET /api/aircraft/[id]/record-rooms": { gate: "aircraft", min: "owner", outsider: "empty", deny: [200, 403, 404], why: "RLS (room_owner_all) returns an empty list to everyone but the owner" },
  "GET /api/aircraft/[id]/record-rooms/[roomId]/opens": { gate: "aircraft", min: "owner" },
  "GET /api/aircraft/[id]/inbox": { gate: "aircraft", min: "viewer", why: "RLS (inbox_read) hides other uploaders' items; a viewer gets an empty list" },
  "GET /api/aircraft/[id]/inbox/[item]/file": { gate: "aircraft", min: "owner", why: "the seeded item was uploaded by the owner; editors see only their own uploads" },
  "GET /api/document/[id]": { gate: "aircraft", min: "viewer", anon: 404, why: "no session reads no row through RLS, so 404, not 401" },
  "GET /api/page/[pageId]/image": { gate: "aircraft", min: "viewer", anon: 404, why: "no session reads no row through RLS, so 404, not 401" },
  "POST /api/signed-entries/[entryId]/print-link": { gate: "aircraft", min: "viewer", why: "anyone who can read the signed entry may print it" },
  "GET /api/aircraft/[id]/ask": { gate: "aircraft", min: "viewer" },
  "POST /api/aircraft/[id]/ask": { gate: "aircraft", min: "viewer", body: () => json({ question: "When was the last annual?" }) },

  // ---------------------------------------------------------------- aircraft: edit
  "POST /api/aircraft/[id]/actions": {
    gate: "aircraft", min: "editor",
    body: () => json({ actions: [{ id: NEW_ID, type: "squawk", description: "new", severity: "low" }] }),
  },
  "POST /api/aircraft/[id]/batches": { gate: "aircraft", min: "editor", body: (t) => json({ id: NEW_ID, logbookId: t.ids.logbook, source: "web_upload", expectedPages: 2 }), cross: [400, 403, 404] },
  "POST /api/aircraft/[id]/blob": {
    gate: "aircraft", min: "editor",
    body: (t) => ({ form: { file: pdf(), path: `${t.aircraft}/docs/new.pdf` } }),
  },
  "POST /api/aircraft/[id]/capture": {
    gate: "aircraft", min: "editor",
    body: (t) => ({ form: { image: jpeg(), logbookId: t.ids.logbook, pageId: NEW_ID, batchId: t.ids.batch, pageSequence: "2" } }),
  },
  "GET /api/document/[id]/analysis": { gate: "aircraft", min: "viewer" },
  "POST /api/document/[id]/analysis": { gate: "aircraft", min: "editor", body: () => json({ action: "cancel", revision: 1 }) },
  "POST /api/document/[id]/analysis/review": { gate: "aircraft", min: "editor", body: () => json({ revision: 1, reviews: [{ finding_id: "finding", decision: "dismiss" }] }) },
  "POST /api/aircraft/[id]/documents/analyze": { gate: "aircraft", min: "editor" },
  "POST /api/aircraft/[id]/documents": { gate: "aircraft", min: "editor", body: () => ({ form: { file: pdf(), title: "New", kind: "other" } }) },
  "POST /api/aircraft/[id]/uploads": { gate: "aircraft", min: "editor", body: (t) => json({ kind: "page", pageId: NEW_ID, logbookId: t.ids.logbook, bytes: 1000 }), cross: [400, 403, 404] },
  "POST /api/aircraft/[id]/engine-history": { gate: "aircraft", min: "editor", body: (t) => json(compression(t, NEW_ID)) },
  "PATCH /api/aircraft/[id]/engine-history/[observation]": { gate: "aircraft", min: "editor", body: (t) => json({ base: BASE, ...compression(t, t.ids.observation) }), cross: STALE },
  "DELETE /api/aircraft/[id]/engine-history/[observation]": { gate: "aircraft", min: "editor", query: () => `?base=${BASE}`, cross: STALE },
  "POST /api/aircraft/[id]/engine-history/components/[component]/position": { gate: "aircraft", min: "editor", body: () => json({ position: "left", base: BASE }), cross: [400, ...STALE], why: ENGINE_CROSS },
  "PATCH /api/aircraft/[id]/engine-history/components/[component]/position": { gate: "aircraft", min: "editor", body: () => json({ position: "left", base: BASE }), cross: [400, ...STALE], why: ENGINE_CROSS },
  "POST /api/aircraft/[id]/equipment/scan": { gate: "aircraft", min: "editor" },
  "POST /api/aircraft/[id]/maintenance/scan": { gate: "aircraft", min: "editor" },
  "POST /api/aircraft/[id]/setup": { gate: "aircraft", min: "editor", body: () => json({ meters: { tach: 4214.8 } }) },
  "POST /api/aircraft/[id]/oil-analysis/import": { gate: "aircraft", min: "editor", body: () => ({ form: { file: pdf() } }) },
  "POST /api/aircraft/[id]/import/csv": { gate: "aircraft", min: "editor", body: (t) => ({ form: { file: csv("date,description\n2020-01-01,Oil change\n"), logbookId: t.ids.logbook } }) },
  "POST /api/aircraft/[id]/inbox": { gate: "aircraft", min: "editor", body: () => ({ form: { file: pdf(), id: NEW_ID } }) },
  "POST /api/aircraft/[id]/inbox/[item]/analyze": { gate: "aircraft", min: "owner", why: "the seeded item was uploaded by the owner; editors see only their own uploads" },
  "POST /api/aircraft/[id]/inbox/[item]/approve": { gate: "aircraft", min: "owner", body: () => json({ base: BASE, kind: "unclassified" }), why: "the seeded item was uploaded by the owner" },
  "POST /api/aircraft/[id]/inbox/[item]/pages": { gate: "aircraft", min: "owner", body: () => json({ image: JPEG_B64, index: 1 }), why: "the seeded item was uploaded by the owner" },
  "POST /api/aircraft/[id]/mechanic-links": {
    gate: "aircraft", min: "editor",
    body: (t) => json({ kind: "squawk", squawkIds: [t.ids.squawk], recipientLabel: "M. Torres", expiresInDays: 7 }),
    cross: [400, 403, 404],
  },
  "PATCH /api/aircraft/[id]/mechanic-links/[linkId]": { gate: "aircraft", min: "editor", body: () => json({ revoke: true }) },
  "POST /api/aircraft/[id]/visits/[visitId]/send": { gate: "aircraft", min: "editor", body: () => json({ recipientLabel: "M. Torres", expiresInDays: 7 }) },
  "POST /api/pages/[pageId]/extract": { gate: "aircraft", min: "editor", body: () => json({ queue: true }) },
  "POST /api/pages/[pageId]/duplicate-decision": { gate: "aircraft", min: "editor", body: () => json({ decision: "keep_both" }) },
  "POST /api/page/[pageId]/document-review": { gate: "aircraft", min: "editor", body: () => json({ approve: true, base: "2026-11-01T00:00:00Z" }) },

  // ---------------------------------------------------------------- aircraft: owner only
  "POST /api/aircraft/[id]/backup/run": { gate: "aircraft", min: "owner" },
  "GET /api/aircraft/[id]/expenses": { gate: "aircraft", min: "owner" },
  "POST /api/aircraft/[id]/expenses": { gate: "aircraft", min: "owner", body: () => json({ id: NEW_ID, date: "2026-10-02", currency: "USD", amount_minor: 100, category: "fuel", cost_type: "variable", basis: "actual" }) },
  "PATCH /api/aircraft/[id]/expenses/[expense]": { gate: "aircraft", min: "owner", body: () => json({ base: BASE, date: "2026-10-03", currency: "USD", amount_minor: 100, category: "fuel", cost_type: "variable", basis: "actual" }), cross: STALE },
  "DELETE /api/aircraft/[id]/expenses/[expense]": { gate: "aircraft", min: "owner", query: () => `?base=${BASE}`, cross: STALE },
  "POST /api/aircraft/[id]/expenses/import": { gate: "aircraft", min: "owner", body: () => json({ csv: "date,currency,amount_minor,category,cost_type,basis\n2026-01-01,USD,1000,fuel,variable,actual\n" }) },
  "POST /api/aircraft/[id]/record-rooms": {
    gate: "aircraft", min: "owner",
    body: (t) => json({ label: "Buyer", audience: "buyer", logbookIds: [t.ids.logbook], documentIds: [t.ids.document], includeSummary: true, expiresInDays: 7 }),
    cross: [400, 403, 404],
  },
  "PATCH /api/aircraft/[id]/record-rooms/[roomId]": { gate: "aircraft", min: "owner", body: () => json({ revoke: true }) },
  "DELETE /api/aircraft/[id]": {
    gate: "aircraft", min: "owner", body: () => json({ confirmTail: "N1CANARY" }), allow: [409],
    why: "the owner check comes first (a shared editor or viewer is 403, a stranger 404); A holds a signed entry, which blocks deletion for the owner too (409, a documented business refusal after the gate)",
  },
  "POST /api/aircraft/[id]/transfer": { gate: "aircraft", min: "owner", body: () => json({ newOwnerEmail: "outsider@example.test", keepAccessAs: "none" }) },
  "POST /api/aircraft/[id]/transfer/pending": { gate: "aircraft", min: "owner", body: () => json({ newOwnerEmail: "buyer-no-account@example.test", keepAccessAs: "none" }) },
  "DELETE /api/aircraft/[id]/transfer/pending": { gate: "aircraft", min: "owner" },

  // ---------------------------------------------------------------- OAuth hand-offs (cookie session, redirect flows)
  "GET /api/backup/[provider]/authorize": { gate: "public", why: "redirects to /login without a session, else to the provider; no data read" },
  "GET /api/backup/[provider]/callback": { gate: "public", why: "state is checked against the signed-in session before tokens are stored" },
  "GET /api/myflightbook/authorize": { gate: "public", why: "redirects to /login without a session, else to MyFlightBook; no data read" },
  "GET /api/myflightbook/callback": { gate: "public", why: "state is checked against the signed-in session before tokens are stored" },

  // ---------------------------------------------------------------- server jobs
  "POST /api/cron/ad-catalog": { gate: "cron" },
  "GET /api/cron/adsb": { gate: "cron" },
  "POST /api/cron/adsb": { gate: "cron" },
  "POST /api/cron/backup": { gate: "cron" },
  "POST /api/cron/daily": { gate: "cron" },
  "POST /api/cron/gaps": { gate: "cron" },
  "GET /api/cron/onboarding": { gate: "cron" },
  "POST /api/cron/onboarding": { gate: "cron" },
  "POST /api/cron/reader": { gate: "cron" },
  "GET /api/admin/storage-check": { gate: "admin", allow: [500], why: "GCS is not configured in tests, so the probe the admin reaches reports failure (500); everyone else is refused first" },

  // ---------------------------------------------------------------- third-party API (OAuth resource server)
  "GET /api/v1/aircraft": { gate: "oauth" },
  "GET /api/v1/aircraft/[id]/airworthiness": { gate: "oauth" },
  "GET /api/v1/aircraft/[id]/equipment": { gate: "oauth" },
  "GET /api/v1/aircraft/[id]/hours": { gate: "oauth" },
  "POST /api/v1/aircraft/[id]/hours": { gate: "oauth", body: () => json({ readings: [{ date: "2026-10-01", tach: 1301 }] }) },
  "GET /api/v1/aircraft/[id]/oil": { gate: "oauth" },
  "GET /api/v1/aircraft/[id]/weightbalance": { gate: "oauth" },

  // ---------------------------------------------------------------- public by design
  "GET /api/oidc/[...path]": { gate: "public", why: "the OAuth authorization server's own endpoints (oidc-provider)" },
  "HEAD /api/oidc/[...path]": { gate: "public", why: "the OAuth authorization server's own endpoints (oidc-provider)" },
  "POST /api/oidc/[...path]": { gate: "public", why: "the OAuth authorization server's own endpoints (oidc-provider)" },
  "PUT /api/oidc/[...path]": { gate: "public", why: "the OAuth authorization server's own endpoints (oidc-provider)" },
  "PATCH /api/oidc/[...path]": { gate: "public", why: "the OAuth authorization server's own endpoints (oidc-provider)" },
  "DELETE /api/oidc/[...path]": { gate: "public", why: "the OAuth authorization server's own endpoints (oidc-provider)" },
  "OPTIONS /api/oidc/[...path]": { gate: "public", why: "the OAuth authorization server's own endpoints (oidc-provider)" },
  "GET /api/onboarding/unsubscribe": { gate: "public", query: () => "?token=forged", why: "a signed unsubscribe token from the email, verified before any write" },
  "POST /api/onboarding/unsubscribe": { gate: "public", query: () => "?token=forged", why: "one-click unsubscribe (RFC 8058) with the signed token" },
  "GET /api/cta/create-account": {
    gate: "public", query: () => "?from=home", status: 303,
    why: "the home page's create-account link (GRO-10): redirects to /login?mode=create and adds one to a daily first-party total; it reads and returns nothing of anyone's",
  },
  "GET /api/ui": { gate: "public", query: () => "?design=v2&next=/hangar", status: 405, why: "inert: answers 405 and changes nothing, so a link on another site cannot flip anyone's design" },
  "POST /api/ui": {
    gate: "public", body: () => ({ form: { design: "v2", next: "/hangar" } }), status: 303,
    why: "saves the caller's own design choice (their own profile row, or a cookie when signed out) and redirects to a same-origin page; a cross-site form is refused by the Fetch Metadata / Origin check",
  },
  "POST /api/csp-report": {
    gate: "public", body: () => ({ raw: JSON.stringify({ "csp-report": { "effective-directive": "script-src-elem", "blocked-uri": "inline" } }), type: "application/csp-report" }), status: 204,
    why: "where browsers post CSP violation reports (csp.config.mjs); it writes only a redacted log line and answers 204 to everyone",
  },
  "GET /api/calendar/[token]": {
    gate: "public", status: 404,
    why: "a private calendar feed: the token is the only key (lib/calendarFeed.ts). A's feed token here is revoked, so it answers like an unknown token, with a 404 and nothing of A's",
  },
};

/** Route parameter values for a target. `[id]` means the aircraft under /api/aircraft and /api/v1, else the row. */
export function paramValue(route: string, name: string, t: Target): string | string[] {
  if (name === "id") {
    if (route.startsWith("/api/me/notifications/")) return t.ids.notification;
    if (route.startsWith("/api/document/")) return t.ids.document;
    return t.aircraft;
  }
  if (name === "path") return [".well-known", "openid-configuration"];
  const map: Record<string, string> = {
    gapId: t.ids.gap, linkId: t.ids.link, roomId: t.ids.room, photoId: t.ids.photo, observation: t.ids.observation,
    component: t.ids.component, expense: t.ids.expense, item: t.ids.inbox, visitId: t.ids.visit, entryId: t.ids.entry,
    pageId: t.ids.page, mutationId: t.ids.mutation, provider: "gdrive", token: `${FEED_TOKEN}.ics`,
  };
  if (!(name in map)) throw new Error(`api-authz-matrix: no value for route parameter [${name}] in ${route}`);
  return map[name];
}
