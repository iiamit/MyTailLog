import { sendPush, type PushOutcome } from "./apns";
import { sendsToIos, sendsToLegacyAndroid, type PushMessage } from "../../../lib/pushPayload";
import { sendFcm } from "./fcm";

/** A device_token row. `app_version` (0210) is absent before that migration and null for builds that don't send it. */
export type Device = { token: string; platform: string; app_version?: string | null };

/** Android devices with an app version on their record read data messages; the rest are legacy (lib/pushPayload.ts). */
export function tokensByPlatform(devices: Device[]): { ios: string[]; android: string[]; legacyAndroid: string[] } {
  const android = devices.filter((d) => d.platform === "android");
  return {
    ios: devices.filter((d) => d.platform === "ios").map((d) => d.token),
    android: android.filter((d) => !!d.app_version).map((d) => d.token),
    legacyAndroid: android.filter((d) => !d.app_version).map((d) => d.token),
  };
}

export async function sendToDevices(devices: Device[], msg: PushMessage): Promise<PushOutcome> {
  const { ios, android, legacyAndroid } = tokensByPlatform(devices);
  // Reading progress is Android-only (lib/pushPayload.ts); iOS shows it in the Live Activity. Legacy Android shows
  // alerts only.
  const [apple, google, legacy] = await Promise.all([
    sendPush(sendsToIos(msg.kind) ? ios : [], msg),
    sendFcm(android, msg),
    sendFcm(sendsToLegacyAndroid(msg.kind) ? legacyAndroid : [], msg, true),
  ]);
  return {
    sent: apple.sent + google.sent + legacy.sent,
    dead: [...apple.dead, ...google.dead, ...legacy.dead],
    error: [apple.error, google.error, legacy.error].filter(Boolean).join("; ") || undefined,
  };
}
