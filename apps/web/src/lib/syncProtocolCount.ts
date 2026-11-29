// REL-06: distinct users per day on sync v1 (the Capacitor app) and sync v2 (the native apps), for the dated
// Capacitor sunset (05 §29.4). First-party: note_sync_protocol (0215) records the caller's account id for the UTC
// day, nothing about the device. The admin page reads the daily totals from admin_sync_protocol_daily.

export type SyncProtocol = "v1" | "v2";

type Rpc = {
  rpc(fn: "note_sync_protocol", args: { p_protocol: SyncProtocol }): PromiseLike<{ error: { message: string } | null }>;
};

/** Users already counted today by this server instance, so a paged first sync makes one call, not one per page. */
const noted = new Set<string>();
let notedDay = "";

/**
 * Counts this user on `protocol` for today. Never throws and never delays the pull's answer beyond one RPC: a
 * counting failure must not cost the phone its sync. A failed call is retried on the next pull.
 */
export async function noteSyncProtocol(db: Rpc, userId: string, protocol: SyncProtocol, now = new Date()): Promise<void> {
  const day = now.toISOString().slice(0, 10);
  if (day !== notedDay) {
    noted.clear();
    notedDay = day;
  }
  const key = `${protocol}:${userId}`;
  if (noted.has(key)) return;
  noted.add(key);
  try {
    const { error } = await db.rpc("note_sync_protocol", { p_protocol: protocol });
    if (error) {
      noted.delete(key);
      console.error("sync protocol count:", protocol, error.message);
    }
  } catch (e) {
    noted.delete(key);
    console.error("sync protocol count:", protocol, e);
  }
}

export type SyncProtocolDay = { day: string; v1_users: number; v2_users: number };

/** v2's share of the day's syncing users, as a whole percentage; a dash when nobody synced. */
export const v2Share = (r: SyncProtocolDay) => {
  const total = Number(r.v1_users) + Number(r.v2_users);
  return total > 0 ? `${Math.round((Number(r.v2_users) / total) * 100)}%` : "–";
};
