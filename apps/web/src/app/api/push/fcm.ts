import { GoogleAuth } from "google-auth-library";
import type { PushOutcome } from "./apns";
import { fcmLegacyMessage, fcmMessage, type PushMessage } from "../../../lib/pushPayload";
import { currentReaderExecution, readerFetch } from "../../../lib/extraction/readerExecution";

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const auth = new GoogleAuth({ scopes: [SCOPE] });
let readerToken: { value: string; expiresAt: number } | undefined;

async function accessToken(): Promise<string | null | undefined> {
  if (!currentReaderExecution()) return auth.getAccessToken();
  if (readerToken && Date.now() < readerToken.expiresAt) return readerToken.value;
  // Cloud Run's fixed, instance-local metadata endpoint requires HTTP. It
  // receives no customer data; never follow redirects or accept a supplied URL.
  // GoogleAuth's metadata refresh has no cancellation API, so bound it here.
  const response = await readerFetch(`http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=${encodeURIComponent(SCOPE)}`, {
    headers: { "Metadata-Flavor": "Google" }, redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok || response.headers.get("metadata-flavor") !== "Google") throw new Error("FCM metadata credentials are unavailable");
  const body: unknown = await response.json();
  const token = body as { access_token?: unknown; expires_in?: unknown; token_type?: unknown } | null;
  if (!token || typeof token.access_token !== "string" || !token.access_token || token.access_token.length > 16_384 ||
      typeof token.expires_in !== "number" || !Number.isFinite(token.expires_in) || token.expires_in <= 0 || token.expires_in > 86_400 ||
      token.token_type !== "Bearer") throw new Error("FCM metadata credentials are invalid");
  readerToken = { value: token.access_token, expiresAt: Date.now() + Math.max(0, token.expires_in - 60) * 1000 };
  return readerToken.value;
}

/** Only a confirmed unregistered token is safe to remove. */
export function isUnregistered(status: number, body: unknown): boolean {
  if (status !== 404 || !body || typeof body !== "object") return false;
  const error = (body as { error?: { details?: Array<{ errorCode?: string }> } }).error;
  return error?.details?.some((d) => d.errorCode === "UNREGISTERED") ?? false;
}

/**
 * Send a push to Android, using the server's Google identity: a data message (lib/pushPayload.ts), or for `legacy`
 * devices (no app version on their record) the notification message they can show.
 */
export async function sendFcm(tokens: string[], msg: PushMessage, legacy = false): Promise<PushOutcome> {
  if (tokens.length === 0) return { sent: 0, dead: [] };
  const project = process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT;
  if (!project) return { sent: 0, dead: [], error: "FCM project is not configured" };

  let credential: string | null | undefined;
  try {
    credential = await accessToken();
  } catch (e) {
    return { sent: 0, dead: [], error: `FCM credentials: ${(e as Error).message}` };
  }
  if (!credential) return { sent: 0, dead: [], error: "FCM credentials are unavailable" };

  const outcome: PushOutcome = { sent: 0, dead: [] };
  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(project)}/messages:send`;
  for (const token of tokens) {
    if (currentReaderExecution()?.signal.aborted) {
      outcome.error ??= "Reader deadline reached before FCM delivery";
      break;
    }
    try {
      const res = await readerFetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message: legacy ? fcmLegacyMessage(token, msg) : fcmMessage(token, msg) }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        outcome.sent++;
      } else {
        const body: unknown = await res.json().catch(() => null);
        if (isUnregistered(res.status, body)) outcome.dead.push(token);
        else outcome.error ??= `FCM answered ${res.status}`;
      }
    } catch (e) {
      outcome.error ??= `FCM request failed: ${(e as Error).message}`;
    }
  }
  return outcome;
}
