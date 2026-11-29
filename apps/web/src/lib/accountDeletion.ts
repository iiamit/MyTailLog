import type { SupabaseClient } from "@supabase/supabase-js";
import { aircraftStoragePath } from "./storagePath";
import type { Database } from "@/lib/database.types";

// Account deletion (App Store guideline 5.1.1(v); 09 §8 item 10, 05 §8.6).
// Deletes every aircraft the caller owns (rows cascade), their stored files,
// then the auth user (user-scoped rows cascade from auth.users). Aircraft
// shared WITH the caller are not theirs and stay; their squawks keep the
// reporter's name with reported_by set null (0085).

export type DeletionError = { error: string; code: string; status: number };

/** How recently the session must have signed in before an irreversible deletion. */
export const RECENT_SIGN_IN_MS = 10 * 60 * 1000;

function jwtPayload(token: string | null | undefined): Record<string, unknown> | null {
  const part = token?.split(".")[1];
  if (!part) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * When the session behind `token` last authenticated, in ms. The access token's
 * `amr` timestamps belong to this session and survive refreshes, so a phone that
 * signed in months ago and only refreshed is not "recent". Without them (an
 * opaque token), the account's `last_sign_in_at` is used. Call only with a token
 * GoTrue has just accepted for `user`.
 */
export function sessionSignedInAt(
  token: string | null | undefined,
  user: { id: string; last_sign_in_at?: string | null },
): number | null {
  const claims = jwtPayload(token);
  if (claims && claims.sub === user.id && Array.isArray(claims.amr)) {
    const stamps = claims.amr
      .map((e) => (e && typeof e === "object" ? (e as { timestamp?: unknown }).timestamp : undefined))
      .filter((t): t is number => typeof t === "number" && Number.isFinite(t));
    if (stamps.length) return Math.max(...stamps) * 1000;
  }
  const at = user.last_sign_in_at ? Date.parse(user.last_sign_in_at) : NaN;
  return Number.isFinite(at) ? at : null;
}

/**
 * Deletion needs a sign-in within RECENT_SIGN_IN_MS. Refused with 401
 * `reauth_required`: the phones already read a 401 from this route as "Sign in
 * again, then delete your account", and the web shows the message.
 */
export function requireRecentSignIn(signedInAt: number | null, now = Date.now()): { ok: true } | DeletionError {
  // A minute of clock skew either way; a sign-in time further in the future is not trusted.
  if (signedInAt != null && signedInAt <= now + 60_000 && now - signedInAt <= RECENT_SIGN_IN_MS) return { ok: true };
  return {
    error: "For your safety, sign out and sign in again, then delete your account. Nothing was deleted.",
    code: "reauth_required",
    status: 401,
  };
}

/** The body must say what it does: `{ "confirm": "DELETE" }` (any case). */
export function parseDeletionRequest(
  body: unknown,
): { ok: true } | DeletionError {
  const confirm =
    body && typeof body === "object"
      ? (body as { confirm?: unknown }).confirm
      : undefined;
  if (
    typeof confirm !== "string" ||
    confirm.trim().toLowerCase() !== "delete"
  ) {
    return { error: 'Type "delete" to confirm.', code: "invalid", status: 400 };
  }
  return { ok: true };
}

type Svc = SupabaseClient<Database>;
type StorageCols = {
  table:
    "page" | "document" | "squawk_photo" | "hours_reading" | "aircraft_inbox";
  cols: string[];
};
const STORED_FILES: StorageCols[] = [
  { table: "page", cols: ["storage_path", "thumbnail_path"] },
  { table: "document", cols: ["storage_path"] },
  { table: "squawk_photo", cols: ["storage_path", "thumbnail_path"] },
  { table: "hours_reading", cols: ["photo_path"] },
  { table: "aircraft_inbox", cols: ["storage_path", "rendered_pages"] },
];

/**
 * Every stored file the rows of these aircraft point at: page scans and
 * thumbnails, documents, squawk photos, meter photos and private inbox
 * originals with their rendered pages. Shared by account and aircraft deletion.
 */
export async function storedPaths(svc: Svc, aircraftIds: string[]): Promise<string[]> {
  const paths: string[] = [];
  for (const { table, cols } of STORED_FILES) {
    for (let start = 0; ; start += 500) {
      const { data, error } = await svc
        .from(table)
        .select(["aircraft_id", ...cols].join(", "))
        .in("aircraft_id", aircraftIds)
        .order("id")
        .range(start, start + 499);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as unknown as Record<string, unknown>[];
      for (const row of rows) {
        const aircraft =
          typeof row.aircraft_id === "string" ? row.aircraft_id : null;
        if (!aircraft) continue;
        for (const c of cols) {
          const path = row[c];
          if (typeof path === "string" && aircraftStoragePath(path, aircraft))
            paths.push(path);
        }
        if (Array.isArray(row.rendered_pages))
          for (const page of row.rendered_pages) {
            const path =
              page && typeof page === "object" ? page.storagePath : null;
            if (typeof path === "string" && aircraftStoragePath(path, aircraft))
              paths.push(path);
          }
      }
      if (rows.length < 500) break;
    }
  }
  return paths;
}

/**
 * Delete one aircraft and every file stored for it. Call only after checking
 * the caller owns it; `db` must be able to read all its rows (the owner's own
 * client can, inbox items included). Files are collected first, the row is
 * deleted (its cascades drop every child record), then the files go: by exact
 * path, then everything left under the aircraft's prefix. If the row delete
 * fails, nothing is removed from storage.
 */
export async function deleteAircraftAndFiles(
  db: Svc,
  aircraftId: string,
  storage: {
    removeBlobs: (paths: string[], aircraftIds: string[]) => Promise<void>;
    removePrefix: (aircraftId: string) => Promise<void>;
  },
): Promise<{ ok: true } | { error: string }> {
  let paths: string[];
  try {
    paths = await storedPaths(db, [aircraftId]);
  } catch (e) {
    return { error: (e as Error).message };
  }
  const { error } = await db.from("aircraft").delete().eq("id", aircraftId);
  if (error) return { error: error.message };
  await storage.removeBlobs(paths, [aircraftId]);
  await storage.removePrefix(aircraftId);
  return { ok: true };
}

/**
 * Runs with the SERVICE client: call only after the route has authenticated
 * `userId` from the caller's own session.
 */
export async function deleteAccount(
  svc: Svc,
  userId: string,
  removeBlobs: (paths: string[], aircraftIds: string[]) => Promise<void>,
): Promise<{ ok: true; deletedAircraft: number } | DeletionError> {
  const { data: owned, error: ownErr } = await svc
    .from("aircraft")
    .select("id")
    .eq("owner_id", userId);
  if (ownErr) return { error: ownErr.message, code: "server", status: 500 };
  const ids = (owned ?? []).map((a) => a.id);

  // Signed authored entries are immutable (0061 trigger), so the cascade would
  // fail halfway. Refuse up front, before anything is removed.
  const signedChecks = [
    svc
      .from("log_entry")
      .select("id", { count: "exact", head: true })
      .eq("authored_by", userId)
      .not("authored_signed_at", "is", null),
    ...(ids.length
      ? [
          svc
            .from("log_entry")
            .select("id", { count: "exact", head: true })
            .in("aircraft_id", ids)
            .not("authored_signed_at", "is", null),
        ]
      : []),
  ];
  for (const { count, error } of await Promise.all(signedChecks)) {
    if (error) return { error: error.message, code: "server", status: 500 };
    if (count) {
      return {
        error:
          "This account has logbook entries signed in MyTailLog, which can't be deleted automatically. Email support@mytaillog.com and we'll remove the account.",
        code: "signed_entries",
        status: 409,
      };
    }
  }

  if (ids.length) {
    let paths: string[];
    try {
      paths = await storedPaths(svc, ids);
    } catch (e) {
      return { error: (e as Error).message, code: "server", status: 500 };
    }
    const { error: delErr } = await svc.from("aircraft").delete().in("id", ids);
    if (delErr) return { error: delErr.message, code: "server", status: 500 };
    await removeBlobs(paths, ids);
  }

  const { error: userErr } = await svc.auth.admin.deleteUser(userId);
  if (userErr) return { error: userErr.message, code: "server", status: 500 };
  return { ok: true, deletedAircraft: ids.length };
}
