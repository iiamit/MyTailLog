import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import type { Device } from "@/app/api/push/devices";
import type { PushMessage } from "@/lib/pushPayload";
import { readingProgressPush } from "@/lib/pushPayload";
import { batchProgress } from "./queueRules";

type Svc = SupabaseClient<Database>;
type Send = (devices: Device[], msg: PushMessage) => Promise<{ sent: number; dead: string[] }>;

const sendToDevices: Send = async (devices, msg) => (await import("@/app/api/push/devices")).sendToDevices(devices, msg);

/**
 * Reading progress for the phones of the person who uploaded the batch (05 §12, NAT-13): a data push per batch per
 * worker round, never for a finished batch (its "pages are read" push replaces the note), and only to Android builds
 * that registered an app version (the others can't draw a data message; iOS shows progress in its Live Activity).
 * Best effort: a failed progress push never holds up reading. Tokens the service reports dead are removed.
 */
export async function sendReadingProgress(svc: Svc, batchId: string, send: Send = sendToDevices): Promise<boolean> {
  const { data: batch } = await svc.from("scan_batch").select("aircraft_id, created_by, expected_pages, completed_at").eq("id", batchId).maybeSingle();
  if (!batch?.created_by || batch.completed_at) return false;
  const [{ data: pages }, { data: devices }] = await Promise.all([
    svc.from("page").select("batch_id, extraction_status, needs_look, duplicate_of_page_id").eq("batch_id", batchId),
    svc.from("device_token").select("*").eq("user_id", batch.created_by).eq("platform", "android"),
  ]);
  const current = ((devices ?? []) as Device[]).filter((d) => d.platform === "android" && !!d.app_version);
  if (!current.length) return false;
  const p = batchProgress(pages ?? [], batch.expected_pages);
  const result = await send(current, readingProgressPush({
    batchId, aircraftId: batch.aircraft_id, read: p.read, total: Math.max(p.expected, p.uploaded),
    active: p.queued + p.reading, waiting: p.waitingAllowance,
  }));
  if (result.dead.length) await svc.from("device_token").delete().in("token", result.dead);
  return result.sent > 0;
}
