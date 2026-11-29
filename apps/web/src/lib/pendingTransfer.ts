import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, PendingTransfer } from "@/lib/database.types";
import { ownedAircraft, parseTransfer, transferOwnedAircraft, type LifecycleFailure, type TransferResult } from "@/lib/aircraftLifecycle";

// ===========================================================================
// Claimable transfer to a buyer with no account yet (owner decision 3, migration 0195). The owner leaves a pending
// transfer for the buyer's email; the buyer gets a claim link by email, signs up or signs in with that email and
// claims it. Ownership moves only on the claim, inside claim_pending_transfer(), which also does what a transfer does
// (the owner-change triggers revoke rooms, mechanic links and calendar feeds). Only sha256(token) is stored: the
// token exists in the email and nowhere else. `db` is always the caller's own client, so the functions' owner and
// email checks are final; the service client is used only to show a claim page its aircraft before sign-in.
// ===========================================================================

type Db = SupabaseClient<Database>;

export const TRANSFER_DAYS = 14;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url, no padding

export const newTransferToken = () => randomBytes(32).toString("base64url");
export const hashTransferToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const isTransferToken = (token: string) => TOKEN_RE.test(token);

const origin = () => (process.env.NEXT_PUBLIC_SITE_URL || "https://mytaillog.com").replace(/\/$/, "");
export const claimUrl = (token: string) => `${origin()}/transfer/${token}`;

const fail = (status: number, code: string, error: string): LifecycleFailure => ({ error, code, status });
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** "j•••@example.com": enough for the buyer to recognise the address the link is for, not enough to harvest it. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "•••";
  return `${local.slice(0, 1)}•••@${domain}`;
}

/**
 * The tail as it may appear in an email to an address the owner typed. aircraft.tail_number is free text, so it is
 * cut to registration characters (letters, digits, hyphen) and 10 of them; anything else reads "an aircraft".
 */
export function emailTail(tail: string | null | undefined): string {
  const t = (tail ?? "").replace(/[^A-Za-z0-9-]/g, "").slice(0, 10);
  return /[A-Za-z0-9]/.test(t) ? t.toUpperCase() : "an aircraft";
}

/** The buyer's email: the claim link, what happens, and that the aircraft stays the owner's until they claim it. */
export function transferEmail(opts: { tail: string; fromEmail: string | null; buyerEmail: string; url: string; expiresAt: string }) {
  opts = { ...opts, tail: emailTail(opts.tail) };
  const from = opts.fromEmail || "The owner";
  const until = fmtDate(opts.expiresAt);
  const subject = `${opts.tail.charAt(0).toUpperCase()}${opts.tail.slice(1)} is being transferred to you on MyTailLog`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f4f1;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#15171b;">
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #d9dad5;border-collapse:collapse;">
      <tr><td style="background:#17191e;padding:18px 28px;color:#f2f1ec;font-size:18px;font-weight:600;">MyTailLog</td></tr>
      <tr><td style="padding:28px;font-size:15px;line-height:1.6;">
        <h1 style="margin:0 0 16px;font-size:22px;line-height:1.25;color:#15171b;">${esc(from)} is transferring ${esc(opts.tail)} to you.</h1>
        <p style="margin:0 0 14px;">The aircraft's logbook index, scanned pages and records move to a free MyTailLog account in your name. Sign up or sign in with <strong>${esc(opts.buyerEmail)}</strong>, then accept the transfer.</p>
        <p style="margin:22px 0;"><a href="${esc(opts.url)}" style="display:inline-block;background:#15171b;color:#ffffff;text-decoration:none;border-radius:6px;padding:12px 18px;font-size:14px;font-weight:600;">Accept ${esc(opts.tail)}</a></p>
        <p style="margin:0 0 14px;color:#454a52;">The link works until ${esc(until)}. Until you accept, ${esc(opts.tail)} stays with its current owner, who can cancel the transfer.</p>
        <p style="margin:0;color:#454a52;">If you weren't expecting this, you can ignore this email.</p>
      </td></tr>
      <tr><td style="padding:16px 28px;border-top:1px solid #d9dad5;color:#636973;font-size:12px;">The paper logbooks remain the legal record. mytaillog.com</td></tr>
    </table></body></html>`;
  const text = `${from} is transferring ${opts.tail} to you.\n\nThe aircraft's logbook index, scanned pages and records move to a free MyTailLog account in your name. Sign up or sign in with ${opts.buyerEmail}, then accept the transfer:\n${opts.url}\n\nThe link works until ${until}. Until you accept, ${opts.tail} stays with its current owner, who can cancel the transfer.\n\nIf you weren't expecting this, you can ignore this email.`;
  return { subject, html, text };
}

export type PendingResult = { ok: true; pending: true; expiresAt: string; emailSent: boolean };
type Send = (opts: { to: string; subject: string; html: string; text: string; idempotencyKey?: string }) => Promise<boolean>;

/**
 * Leave a pending transfer for `{ newOwnerEmail, keepAccessAs }` (the transfer body) and mail the buyer the link.
 * The pending row is saved before the email goes; a failed email is reported (`emailSent: false`), so the owner can
 * cancel and try again, and never undoes the row.
 */
export async function createPendingTransfer(
  db: Db,
  user: { id: string; email?: string | null },
  aircraftId: string,
  body: unknown,
  send: Send,
): Promise<PendingResult | LifecycleFailure> {
  const owned = await ownedAircraft(db, aircraftId, user.id);
  if ("error" in owned) return owned;
  const input = parseTransfer(body);
  if ("error" in input) return input;
  if (user.email && input.newOwnerEmail === user.email.toLowerCase()) return fail(400, "invalid", "You already own this aircraft.");

  const token = newTransferToken();
  const { data, error } = await db.rpc("create_pending_transfer", {
    p_aircraft: aircraftId,
    p_buyer_email: input.newOwnerEmail,
    p_token_hash: hashTransferToken(token),
    p_keep_access: input.keepAccessAs,
  });
  if (error || !data) {
    const msg = error?.message ?? "";
    if (/already pending/i.test(msg)) return fail(409, "pending_exists", "A transfer of this aircraft is already pending. Cancel it first.");
    if (/only the owner/i.test(msg)) return fail(403, "owner_only", "Only the owner can do this.");
    if (/already own/i.test(msg)) return fail(400, "invalid", "You already own this aircraft.");
    if (/transfer links today/i.test(msg)) return fail(429, "rate_limited", msg);
    return fail(500, "failed", msg || "The transfer wasn't saved.");
  }
  const emailSent = await send({
    to: input.newOwnerEmail,
    ...transferEmail({ tail: data.tail, fromEmail: user.email ?? null, buyerEmail: input.newOwnerEmail, url: claimUrl(token), expiresAt: data.expires_at }),
    idempotencyKey: `pending-transfer-${data.id}`,
  });
  return { ok: true, pending: true, expiresAt: data.expires_at, emailSent };
}

/** Cancel the aircraft's pending transfer (owner only). `cancelled` is false when nothing was pending. */
export async function cancelPendingTransfer(db: Db, userId: string, aircraftId: string): Promise<{ ok: true; cancelled: boolean } | LifecycleFailure> {
  const owned = await ownedAircraft(db, aircraftId, userId);
  if ("error" in owned) return owned;
  const { data, error } = await db.rpc("cancel_pending_transfer", { p_aircraft: aircraftId });
  if (error) return /only the owner/i.test(error.message) ? fail(403, "owner_only", "Only the owner can do this.") : fail(500, "failed", error.message);
  return { ok: true, cancelled: data === true };
}

export type PendingView = Pick<PendingTransfer, "buyer_email" | "expires_at" | "keep_access_as" | "created_at">;

/** The aircraft's live pending transfer as its owner sees it through RLS, or null. */
export async function pendingTransferFor(db: Db, aircraftId: string, now = new Date()): Promise<PendingView | null> {
  const { data } = await db
    .from("pending_transfer")
    .select("buyer_email, expires_at, keep_access_as, created_at")
    .eq("aircraft_id", aircraftId)
    .eq("status", "pending")
    .gt("expires_at", now.toISOString())
    .maybeSingle();
  return data ?? null;
}

export type ClaimPreview =
  | { state: "invalid" }
  | { state: "pending" | "claimed" | "cancelled" | "expired"; tail: string; buyerEmail: string; expiresAt: string; aircraftId: string };

/** What the claim page shows before anyone signs in: the token is the proof, as on /r. Service client, read only. */
export async function claimPreview(service: Db, token: string, now = new Date()): Promise<ClaimPreview> {
  if (!isTransferToken(token)) return { state: "invalid" };
  const { data } = await service
    .from("pending_transfer")
    .select("aircraft_id, buyer_email, status, expires_at")
    .eq("token_hash", hashTransferToken(token))
    .maybeSingle();
  if (!data) return { state: "invalid" };
  const { data: ac } = await service.from("aircraft").select("tail_number").eq("id", data.aircraft_id).maybeSingle();
  const state = data.status === "pending" && new Date(data.expires_at) <= now ? "expired" : data.status;
  return { state, tail: ac?.tail_number ?? "the aircraft", buyerEmail: data.buyer_email, expiresAt: data.expires_at, aircraftId: data.aircraft_id };
}

/** Claim as the signed-in caller. The function checks the email, the expiry and that the link is still open. */
export async function claimPendingTransfer(db: Db, token: string): Promise<{ ok: true; aircraftId: string; tail: string } | LifecycleFailure> {
  if (!isTransferToken(token)) return fail(404, "invalid", "This transfer link isn't valid.");
  const { data, error } = await db.rpc("claim_pending_transfer", { p_token_hash: hashTransferToken(token) });
  if (error || !data) {
    const msg = error?.message ?? "";
    if (/sign in/i.test(msg)) return fail(401, "unauthorized", "Sign in to accept this transfer.");
    if (/different email/i.test(msg)) return fail(403, "wrong_email", "This transfer is for a different email address. Sign in with the address it was sent to.");
    if (/already claimed/i.test(msg)) return fail(409, "claimed", "This transfer was already accepted.");
    if (/cancelled/i.test(msg)) return fail(410, "cancelled", "The owner cancelled this transfer.");
    if (/expired/i.test(msg)) return fail(410, "expired", "This transfer link has expired. Ask the owner to send a new one.");
    if (/changed hands/i.test(msg)) return fail(409, "changed_hands", "This aircraft changed hands after the link was sent. Ask the owner for a new one.");
    if (/isn.t valid/i.test(msg)) return fail(404, "invalid", "This transfer link isn't valid.");
    return fail(500, "failed", msg || "The transfer didn't go through.");
  }
  return { ok: true, aircraftId: data.aircraft_id, tail: data.tail };
}

/**
 * The owner's "Transfer {tail}": straight to an existing account (transfer_aircraft, unchanged), else, for an email
 * with no account yet, a pending transfer the buyer claims after signing up. Every other refusal is returned as is.
 */
export async function transferOrLeavePending(
  db: Db,
  service: () => Db,
  user: { id: string; email?: string | null },
  aircraftId: string,
  body: unknown,
  send: Send,
): Promise<TransferResult | PendingResult | LifecycleFailure> {
  const moved = await transferOwnedAircraft(db, service, user, aircraftId, body);
  if ("error" in moved && moved.code === "no_account") return createPendingTransfer(db, user, aircraftId, body, send);
  return moved;
}

/**
 * POST /api/aircraft/{id}/transfer keeps its 09 §4.13 contract (404 no_account for an email with no account) unless
 * the client opts in with `ifNoAccount: "pending"`, which leaves a pending transfer instead, so native clients can
 * use one call.
 */
export function wantsPendingFallback(body: unknown): boolean {
  return typeof body === "object" && body !== null && (body as { ifNoAccount?: unknown }).ifNoAccount === "pending";
}
