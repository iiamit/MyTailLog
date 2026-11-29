import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { deleteAircraftAndFiles } from "@/lib/accountDeletion";
import { tailMatches } from "@/lib/v2/details";

// Aircraft lifecycle (09 §4.13): delete and transfer, owner only and online only. Shared by the web
// actions and the native API (DELETE /api/aircraft/{id}, POST /api/aircraft/{id}/transfer). `db` is
// the caller's own client, so RLS still applies; the service client is used only after the transfer
// RPC has proved ownership, to clean up what the old owner can no longer write.

type Db = SupabaseClient<Database>;
export type LifecycleFailure = { error: string; code: string; status: number };
export type Storage = {
  removeBlobs: (paths: string[], aircraftIds: string[]) => Promise<void>;
  removePrefix: (aircraftId: string) => Promise<void>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const fail = (status: number, code: string, error: string): LifecycleFailure => ({ error, code, status });
const field = (body: unknown, key: string): unknown => (body && typeof body === "object" ? (body as Record<string, unknown>)[key] : undefined);

/**
 * The aircraft's tail when `userId` owns it. An aircraft the caller can't see is 404 (RLS hides it);
 * one they can see through a share, as editor or viewer, is 403.
 */
export async function ownedAircraft(db: Db, aircraftId: string, userId: string): Promise<{ tail: string } | LifecycleFailure> {
  if (!UUID.test(aircraftId)) return fail(404, "not_found", "Aircraft not found.");
  const { data, error } = await db.from("aircraft").select("owner_id, tail_number").eq("id", aircraftId).maybeSingle();
  if (error) return fail(500, "failed", error.message);
  if (!data) return fail(404, "not_found", "Aircraft not found.");
  if (data.owner_id !== userId) return fail(403, "owner_only", "Only the owner can do this.");
  return { tail: data.tail_number };
}

/**
 * Delete: `{ confirmTail }` must match the tail number, ignoring case. Signed entries are immutable
 * (0061), so an aircraft that has any is refused before anything is removed. Then the row goes (its
 * cascades drop every child record) and every stored file after it (lib/accountDeletion).
 */
export async function deleteOwnedAircraft(
  db: Db,
  userId: string,
  aircraftId: string,
  body: unknown,
  storage: Storage,
): Promise<{ ok: true } | LifecycleFailure> {
  const owned = await ownedAircraft(db, aircraftId, userId);
  if ("error" in owned) return owned;
  const typed = field(body, "confirmTail");
  if (typeof typed !== "string" || !tailMatches(typed, owned.tail)) return fail(400, "confirm_mismatch", `Type ${owned.tail} to confirm.`);

  const { count, error: signedError } = await db
    .from("log_entry")
    .select("id", { count: "exact", head: true })
    .eq("aircraft_id", aircraftId)
    .not("authored_signed_at", "is", null);
  if (signedError) return fail(500, "failed", signedError.message);
  if (count) {
    return fail(409, "signed_entries", "This aircraft has logbook entries signed in MyTailLog, which can't be deleted automatically. Email support@mytaillog.com and we'll help.");
  }

  const deleted = await deleteAircraftAndFiles(db, aircraftId, storage);
  if ("error" in deleted) return fail(500, "failed", deleted.error);
  return { ok: true };
}

export type TransferResult = { ok: true; revokedRooms: number; revokedLinks: number; partial: boolean };

/** `{ newOwnerEmail, keepAccessAs: 'viewer' | 'none' }`. */
export function parseTransfer(body: unknown): { newOwnerEmail: string; keepAccessAs: "viewer" | "none" } | LifecycleFailure {
  const email = field(body, "newOwnerEmail");
  const keep = field(body, "keepAccessAs");
  if (typeof email !== "string" || !EMAIL.test(email.trim())) return fail(400, "invalid", "Enter the new owner's email.");
  if (keep !== "viewer" && keep !== "none") return fail(400, "invalid", "keepAccessAs must be viewer or none.");
  return { newOwnerEmail: email.trim().toLowerCase(), keepAccessAs: keep };
}

/**
 * Transfer: the owner-checked transfer_aircraft() RPC moves the aircraft, and its owner-change trigger
 * revokes live record rooms and mechanic links (0068, 0076). The counts are the links that were live
 * before. Then, with the old owner no longer able to write them, the service client repeats the
 * revocation and, when asked, gives the old owner view access. A failed clean-up never undoes the
 * transfer: the result says `partial`.
 */
export async function transferOwnedAircraft(
  db: Db,
  service: () => Db,
  user: { id: string; email?: string | null },
  aircraftId: string,
  body: unknown,
): Promise<TransferResult | LifecycleFailure> {
  const owned = await ownedAircraft(db, aircraftId, user.id);
  if ("error" in owned) return owned;
  const input = parseTransfer(body);
  if ("error" in input) return input;

  const now = new Date().toISOString();
  const live = async (table: "record_room" | "mechanic_link") => {
    const { count } = await db.from(table).select("id", { count: "exact", head: true })
      .eq("aircraft_id", aircraftId).is("revoked_at", null).gt("expires_at", now);
    return count ?? 0;
  };
  const [revokedRooms, revokedLinks] = await Promise.all([live("record_room"), live("mechanic_link")]);

  const { error } = await db.rpc("transfer_aircraft", { target_aircraft: aircraftId, new_owner_email: input.newOwnerEmail });
  if (error) {
    if (/no mytaillog account/i.test(error.message)) return fail(404, "no_account", `No MyTailLog account uses ${input.newOwnerEmail}.`);
    if (/already own/i.test(error.message)) return fail(400, "invalid", "You already own this aircraft.");
    if (/only the owner/i.test(error.message)) return fail(403, "owner_only", "Only the owner can do this.");
    return fail(500, "failed", error.message);
  }

  let partial = false;
  try {
    const svc = service();
    const results = await Promise.all([
      svc.from("record_room").update({ revoked_at: now }).eq("aircraft_id", aircraftId).is("revoked_at", null),
      svc.from("mechanic_link").update({ revoked_at: now }).eq("aircraft_id", aircraftId).is("revoked_at", null),
      ...(input.keepAccessAs === "viewer" && user.email
        ? [svc.from("aircraft_share").insert({ aircraft_id: aircraftId, invited_email: user.email.toLowerCase(), role: "viewer", invited_by: user.id })]
        : []),
    ]);
    partial = results.some((r) => r.error) || (input.keepAccessAs === "viewer" && !user.email);
  } catch {
    partial = true;
  }
  return { ok: true, revokedRooms, revokedLinks, partial };
}

/** A native request's JSON body, or null. JSON only: a cross-site form can't send it without a CORS preflight (the cookie fallback). */
export async function jsonBody(req: Request): Promise<unknown> {
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return null;
  return req.json().catch(() => null);
}

type LifecycleUser = { id: string; email?: string | null };

/** The DELETE and transfer routes: 401 without a session, then the owner-only call on the JSON body. */
export async function lifecycleResponse<T extends object>(
  req: Request,
  user: LifecycleUser | null,
  run: (user: LifecycleUser, body: unknown) => Promise<T | LifecycleFailure>,
): Promise<Response> {
  if (!user) return Response.json({ error: "Not signed in.", code: "unauthorized" }, { status: 401 });
  const r = await run(user, await jsonBody(req));
  if ("error" in r) return Response.json({ error: r.error, code: r.code }, { status: r.status });
  return Response.json(r);
}
