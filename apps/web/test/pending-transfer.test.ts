import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cancelPendingTransfer, claimPendingTransfer, claimPreview, createPendingTransfer, emailTail, hashTransferToken, isTransferToken, maskEmail,
  newTransferToken, transferEmail, transferOrLeavePending, wantsPendingFallback,
} from "../src/lib/pendingTransfer";

// Owner decision 3 (0195): a buyer with no account gets a pending transfer they claim after signing up. These cover
// the app side: the owner check before any write, the token never stored or shown in clear, the email, the fall-back
// from a direct transfer, and how each refusal of the claim function reaches the buyer. The SQL rules themselves
// (RLS, wrong email, expiry, cancel, double claim) are in supabase/tests/pending-transfer.sql.
const AC = "10000000-0000-4000-8000-000000000001";
const OWNER = { id: "00000000-0000-4000-8000-00000000000a", email: "seller@example.test" };
type Db = Parameters<typeof createPendingTransfer>[0];

function fakeDb(opts: { owner?: string; rpc?: (name: string, args: Record<string, unknown>) => { data?: unknown; error?: { message: string } | null }; rows?: Record<string, unknown> } = {}) {
  const rpcs: { name: string; args: Record<string, unknown> }[] = [];
  const from = (table: string) => {
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "gt", "in", "update", "insert"]) chain[m] = () => chain;
    chain.maybeSingle = async () => {
      if (table === "aircraft") return { data: opts.owner === undefined ? { owner_id: OWNER.id, tail_number: "N734DM" } : opts.owner ? { owner_id: opts.owner, tail_number: "N734DM" } : null, error: null };
      return { data: opts.rows?.[table] ?? null, error: null };
    };
    chain.then = (ok: (v: unknown) => void) => Promise.resolve({ data: [], count: 0, error: null }).then(ok);
    return chain;
  };
  const rpc = async (name: string, args: Record<string, unknown>) => {
    rpcs.push({ name, args });
    return { data: null, error: null, ...opts.rpc?.(name, args) };
  };
  return { db: { from, rpc } as unknown as Db, rpcs };
}

const sent: { to: string; subject: string; html: string; text: string; idempotencyKey?: string }[] = [];
const send = async (m: (typeof sent)[number]) => (sent.push(m), true);

test("tokens are 32 random bytes; only the sha256 hex is sent to the database", async () => {
  const t = newTransferToken();
  assert.ok(isTransferToken(t));
  assert.notEqual(t, newTransferToken());
  assert.match(hashTransferToken(t), /^[0-9a-f]{64}$/);
  assert.equal(isTransferToken("short"), false);

  sent.length = 0;
  const { db, rpcs } = fakeDb({ rpc: () => ({ data: { id: "p1", expires_at: "2026-12-13T00:00:00Z", tail: "N734DM" } }) });
  const r = await createPendingTransfer(db, OWNER, AC, { newOwnerEmail: " Buyer@Example.test ", keepAccessAs: "viewer" }, send);
  assert.deepEqual(r, { ok: true, pending: true, expiresAt: "2026-12-13T00:00:00Z", emailSent: true });
  assert.equal(rpcs.length, 1);
  assert.equal(rpcs[0].name, "create_pending_transfer");
  assert.equal(rpcs[0].args.p_buyer_email, "buyer@example.test");
  assert.equal(rpcs[0].args.p_keep_access, "viewer");
  const hash = String(rpcs[0].args.p_token_hash);
  assert.match(hash, /^[0-9a-f]{64}$/);
  // The emailed link carries the token whose hash was stored, and nothing else carries the token.
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "buyer@example.test");
  const token = /\/transfer\/([A-Za-z0-9_-]{43})/.exec(sent[0].html)?.[1];
  assert.ok(token, "the claim link is in the email");
  assert.equal(hashTransferToken(token!), hash);
  assert.ok(!JSON.stringify(r).includes(token!), "the token is not returned to the owner");
  assert.equal(sent[0].idempotencyKey, "pending-transfer-p1");
});

for (const [role, owner] of [["editor or viewer", "someone-else"], ["stranger", ""]] as const) {
  test(`${role}: a pending transfer is refused before the database function or the email`, async () => {
    sent.length = 0;
    const { db, rpcs } = fakeDb({ owner });
    const r = await createPendingTransfer(db, { id: "x", email: "x@example.test" }, AC, { newOwnerEmail: "b@example.test", keepAccessAs: "none" }, send);
    assert.equal("error" in r && r.status, owner ? 403 : 404);
    const c = await cancelPendingTransfer(db, "x", AC);
    assert.equal("error" in c && c.status, owner ? 403 : 404);
    assert.deepEqual(rpcs, []);
    assert.equal(sent.length, 0);
  });
}

test("a second pending transfer and a bad body are refused with the owner's words", async () => {
  const { db } = fakeDb({ rpc: () => ({ error: { message: "A transfer of this aircraft is already pending. Cancel it first." } }) });
  const r = await createPendingTransfer(db, OWNER, AC, { newOwnerEmail: "b@example.test", keepAccessAs: "none" }, send);
  assert.deepEqual(r, { error: "A transfer of this aircraft is already pending. Cancel it first.", code: "pending_exists", status: 409 });
  const bad = await createPendingTransfer(db, OWNER, AC, { newOwnerEmail: "not-an-email", keepAccessAs: "none" }, send);
  assert.equal("error" in bad && bad.code, "invalid");
  const self = await createPendingTransfer(db, OWNER, AC, { newOwnerEmail: "SELLER@example.test", keepAccessAs: "none" }, send);
  assert.equal("error" in self && self.error, "You already own this aircraft.");
});

test("a failed email keeps the pending row and says so", async () => {
  const { db } = fakeDb({ rpc: () => ({ data: { id: "p2", expires_at: "2026-12-13T00:00:00Z", tail: "N734DM" } }) });
  const r = await createPendingTransfer(db, OWNER, AC, { newOwnerEmail: "b@example.test", keepAccessAs: "none" }, async () => false);
  assert.deepEqual(r, { ok: true, pending: true, expiresAt: "2026-12-13T00:00:00Z", emailSent: false });
});

test("Transfer: an existing account moves now; an email with no account gets a pending transfer instead", async () => {
  sent.length = 0;
  const direct = fakeDb();
  const moved = await transferOrLeavePending(direct.db, () => direct.db, OWNER, AC, { newOwnerEmail: "has-account@example.test", keepAccessAs: "none" }, send);
  assert.equal("ok" in moved && !("pending" in moved), true);
  assert.deepEqual(direct.rpcs.map((r) => r.name), ["transfer_aircraft"]);
  assert.equal(sent.length, 0);

  const none = fakeDb({
    rpc: (name) => name === "transfer_aircraft"
      ? { error: { message: "No MyTailLog account for b@example.test" } }
      : { data: { id: "p3", expires_at: "2026-12-13T00:00:00Z", tail: "N734DM" } },
  });
  const pending = await transferOrLeavePending(none.db, () => none.db, OWNER, AC, { newOwnerEmail: "b@example.test", keepAccessAs: "none" }, send);
  assert.equal("pending" in pending && pending.pending, true);
  assert.deepEqual(none.rpcs.map((r) => r.name), ["transfer_aircraft", "create_pending_transfer"]);
  assert.equal(sent.length, 1);

  const other = fakeDb({ rpc: () => ({ error: { message: "Only the owner can transfer this aircraft" } }) });
  const refused = await transferOrLeavePending(other.db, () => other.db, OWNER, AC, { newOwnerEmail: "b@example.test", keepAccessAs: "none" }, send);
  assert.equal("error" in refused && refused.code, "owner_only");
  assert.deepEqual(other.rpcs.map((r) => r.name), ["transfer_aircraft"], "no pending transfer after any other refusal");
});

test("claim: each refusal of the claim function reaches the buyer as a clear status", async () => {
  const token = newTransferToken();
  const cases: [string, number, string][] = [
    ["Sign in to claim this transfer", 401, "unauthorized"],
    ["This transfer is for a different email address", 403, "wrong_email"],
    ["This transfer was already claimed", 409, "claimed"],
    ["The owner cancelled this transfer", 410, "cancelled"],
    ["This transfer link has expired", 410, "expired"],
    ["This aircraft changed hands after the link was made", 409, "changed_hands"],
    ["This transfer link isn't valid", 404, "invalid"],
  ];
  for (const [message, status, code] of cases) {
    const { db } = fakeDb({ rpc: () => ({ error: { message } }) });
    const r = await claimPendingTransfer(db, token);
    assert.equal("error" in r && r.status, status, message);
    assert.equal("error" in r && r.code, code, message);
  }
  const ok = fakeDb({ rpc: () => ({ data: { aircraft_id: AC, tail: "N734DM" } }) });
  assert.deepEqual(await claimPendingTransfer(ok.db, token), { ok: true, aircraftId: AC, tail: "N734DM" });
  assert.deepEqual(ok.rpcs, [{ name: "claim_pending_transfer", args: { p_token_hash: hashTransferToken(token) } }]);
  // A malformed token never reaches the database.
  const bad = fakeDb();
  assert.equal(("error" in (await claimPendingTransfer(bad.db, "../etc")) ? 404 : 0), 404);
  assert.deepEqual(bad.rpcs, []);
});

test("claim page preview: unknown links read as invalid; a pending link past its date reads as expired", async () => {
  const token = newTransferToken();
  assert.deepEqual(await claimPreview(fakeDb().db, token), { state: "invalid" });
  assert.deepEqual(await claimPreview(fakeDb().db, "nope"), { state: "invalid" });
  const row = { aircraft_id: AC, buyer_email: "b@example.test", status: "pending", expires_at: "2026-11-01T00:00:00Z" };
  const p = await claimPreview(fakeDb({ rows: { pending_transfer: row } }).db, token, new Date("2026-11-29T00:00:00Z"));
  assert.equal(p.state, "expired");
  const live = await claimPreview(fakeDb({ rows: { pending_transfer: { ...row, expires_at: "2026-12-10T00:00:00Z" } } }).db, token, new Date("2026-11-29T00:00:00Z"));
  assert.equal(live.state, "pending");
  assert.equal("tail" in live && live.tail, "N734DM");
});

test("the buyer's email names the aircraft, the address to use and the date, and escapes what the owner typed", () => {
  const m = transferEmail({ tail: "N734DM", fromEmail: "<b>owner</b>@example.test", buyerEmail: "b@example.test", url: "https://mytaillog.com/transfer/abc", expiresAt: "2026-12-13T00:00:00Z" });
  assert.equal(m.subject, "N734DM is being transferred to you on MyTailLog");
  assert.ok(m.html.includes("&lt;b&gt;owner&lt;/b&gt;"));
  assert.ok(!m.html.includes("<b>owner"));
  assert.ok(m.html.includes("b@example.test") && m.html.includes("Dec 13, 2026"));
  assert.ok(m.text.split(/\s+/).some((word) => word === "https://mytaillog.com/transfer/abc"));
  assert.equal(maskEmail("jane@example.com"), "j•••@example.com");
});

test("the email's subject and heading carry only a registration-shaped tail, whatever the owner typed", () => {
  assert.equal(emailTail("n734dm"), "N734DM");
  assert.equal(emailTail("C-GABC"), "C-GABC");
  assert.equal(emailTail("FREE CASH click http://x.example"), "FREECASHCL");
  assert.equal(emailTail("<>!!"), "an aircraft");
  const m = transferEmail({ tail: "Win $$$ now: visit evil.example", fromEmail: null, buyerEmail: "b@example.test", url: "https://mytaillog.com/transfer/abc", expiresAt: "2026-12-13T00:00:00Z" });
  assert.equal(m.subject, "WINNOWVISI is being transferred to you on MyTailLog");
  assert.ok(!m.html.includes("evil.example") && !m.text.includes("evil.example"));
  assert.equal(transferEmail({ tail: "!!", fromEmail: null, buyerEmail: "b@example.test", url: "u", expiresAt: "2026-12-13T00:00:00Z" }).subject,
    "An aircraft is being transferred to you on MyTailLog");
});

test("the per-owner daily cap reaches the owner as 429", async () => {
  sent.length = 0;
  const { db } = fakeDb({ rpc: () => ({ error: { message: "That's 5 transfer links today. Try again tomorrow." } }) });
  const r = await createPendingTransfer(db, OWNER, AC, { newOwnerEmail: "b@example.test", keepAccessAs: "none" }, send);
  assert.equal("error" in r && r.status, 429);
  assert.equal(sent.length, 0);
});

test("the direct transfer route leaves a pending transfer only when the client opts in", () => {
  assert.equal(wantsPendingFallback({ newOwnerEmail: "b@example.test", keepAccessAs: "none", ifNoAccount: "pending" }), true);
  assert.equal(wantsPendingFallback({ newOwnerEmail: "b@example.test", keepAccessAs: "none" }), false);
  assert.equal(wantsPendingFallback({ ifNoAccount: true }), false);
  assert.equal(wantsPendingFallback(null), false);
});
