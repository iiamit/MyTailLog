import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { decryptLinkToken, encryptLinkToken } from "./crypto";

// ===========================================================================
// The public sample record room (GRO-06, G-09): a buyer's room on the demo aircraft N734DM, so anyone can see what an
// IA or a buyer sees without an account. It is an ordinary record room (D18 holds: 180 days at most), owned by the
// aircraft's owner, the system account the seed script sets up (scripts/seed-sample-room.ts). The daily cron calls
// ensureSampleRoom(), which makes a fresh room once the live one has under 30 days left and then revokes the older
// ones, so /sample-room (which redirects to the newest live room) never breaks. Which aircraft is the sample is the
// app_setting `sample_room_aircraft`; with no setting, nothing happens. Relative imports only: the seed script loads
// this file outside Next.
// ===========================================================================

type Db = SupabaseClient<Database>;

export const SAMPLE_SETTING = "sample_room_aircraft";
export const SAMPLE_LABEL = "Public sample";
export const SAMPLE_DAYS = 180;
/** Make the next room this long before the live one ends. */
export const RENEW_BEFORE_DAYS = 30;
const DAY = 86_400_000;

/** Preserve the previous owner's access before handing the sample to its system account. */
export async function assignSampleOwner(svc: Db, aircraft: { id: string; owner_id: string }, systemId: string): Promise<void> {
  const { data: owner, error: ownerError } = await svc.from("profile").select("email").eq("id", aircraft.owner_id).maybeSingle();
  if (ownerError || !owner?.email) throw new Error("Could not find the sample aircraft owner's email; ownership was not changed.");
  const { error: shareError } = await svc.from("aircraft_share").upsert({
    aircraft_id: aircraft.id, invited_email: owner.email.toLowerCase(), role: "viewer", invited_by: systemId,
  }, { onConflict: "aircraft_id,invited_email", ignoreDuplicates: true });
  if (shareError) throw new Error(`Could not preserve the sample owner's access: ${shareError.message}`);
  const { error } = await svc.from("aircraft").update({ owner_id: systemId }).eq("id", aircraft.id);
  if (error) throw new Error(`Could not change the sample aircraft's owner: ${error.message}`);
}

export type SampleResult =
  | { status: "unconfigured" }
  | { status: "missing_aircraft"; aircraftId: string }
  | { status: "ok"; roomId: string; expiresAt: string }
  | { status: "created"; roomId: string; expiresAt: string; revoked: number }
  | { status: "failed"; error: string };

async function sampleAircraft(svc: Db): Promise<{ id: string; owner_id: string } | { missing: string } | null> {
  const { data: setting } = await svc.from("app_setting").select("value").eq("key", SAMPLE_SETTING).maybeSingle();
  const id = setting?.value?.trim();
  if (!id) return null;
  const { data: ac } = await svc.from("aircraft").select("id, owner_id").eq("id", id).maybeSingle();
  return ac ?? { missing: id };
}

/** Live sample rooms on the aircraft, newest expiry first. */
async function liveRooms(svc: Db, aircraftId: string, now: Date) {
  const { data, error } = await svc
    .from("record_room")
    .select("id, expires_at, token_enc")
    .eq("aircraft_id", aircraftId)
    .eq("label", SAMPLE_LABEL)
    .is("revoked_at", null)
    .gt("expires_at", now.toISOString())
    .order("expires_at", { ascending: false });
  if (error) throw new Error(error.message);
  return data ?? [];
}

/**
 * Keep one live sample room with at least RENEW_BEFORE_DAYS left. Service client (the cron and the seed script). The
 * room shows the summary, the dossier and every logbook with its scanned pages, on the whole-life map; no documents
 * (registration and the like stay out of a public page even on a demo aircraft).
 */
export async function ensureSampleRoom(svc: Db, now = new Date()): Promise<SampleResult> {
  try {
    const ac = await sampleAircraft(svc);
    if (!ac) return { status: "unconfigured" };
    if ("missing" in ac) return { status: "missing_aircraft", aircraftId: ac.missing };
    const rooms = await liveRooms(svc, ac.id, now);
    const newest = rooms[0];
    if (newest && Date.parse(newest.expires_at) - now.getTime() > RENEW_BEFORE_DAYS * DAY) {
      return { status: "ok", roomId: newest.id, expiresAt: newest.expires_at };
    }
    const { data: books } = await svc.from("logbook").select("id").eq("aircraft_id", ac.id);
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now.getTime() + SAMPLE_DAYS * DAY).toISOString();
    const { data: made, error } = await svc
      .from("record_room")
      .insert({
        aircraft_id: ac.id,
        created_by: ac.owner_id,
        label: SAMPLE_LABEL,
        token_hash: createHash("sha256").update(token).digest("hex"),
        token_enc: encryptLinkToken(token),
        include_summary: true,
        include_dossier: true,
        logbook_ids: (books ?? []).map((b) => b.id),
        include_scans: true,
        document_ids: [],
        audience: "buyer",
        map_window: "whole_life",
        expires_at: expiresAt,
      })
      .select("id")
      .single();
    if (error || !made) return { status: "failed", error: error?.message ?? "insert returned nothing" };
    // One live sample link: the older ones go once the new one exists.
    const older = rooms.map((r) => r.id);
    if (older.length) await svc.from("record_room").update({ revoked_at: now.toISOString() }).in("id", older);
    return { status: "created", roomId: made.id, expiresAt, revoked: older.length };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}

/** The path of the newest live sample room (/r/<token>), or null when there is none. */
export async function sampleRoomPath(svc: Db, now = new Date()): Promise<string | null> {
  const ac = await sampleAircraft(svc);
  if (!ac || "missing" in ac) return null;
  for (const room of await liveRooms(svc, ac.id, now)) {
    const token = room.token_enc ? decryptLinkToken(room.token_enc) : null;
    if (token) return `/r/${token}`;
  }
  return null;
}

/** Whether `room` is the public sample room: its label and the configured sample aircraft (a label alone is typeable). */
export async function isSampleRoom(svc: Db, room: { label: string; aircraft_id: string }): Promise<boolean> {
  if (room.label !== SAMPLE_LABEL) return false;
  const { data } = await svc.from("app_setting").select("value").eq("key", SAMPLE_SETTING).maybeSingle();
  return data?.value?.trim() === room.aircraft_id;
}
