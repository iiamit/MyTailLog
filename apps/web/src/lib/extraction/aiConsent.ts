import { createServiceClient } from "@/lib/supabase/service";
import type { AiProvider } from "./aiContext";

import { AI_CONSENT_VERSION, AI_PROVIDERS } from "@/lib/aiDisclosure";
export { AI_CONSENT_VERSION, AI_PROVIDERS };
const permissionUrl = `${(process.env.NEXT_PUBLIC_SITE_URL || "https://mytaillog.com").replace(/\/$/, "")}/ai-permission`;
export const AI_CONSENT_MESSAGE = `AI data-sharing permission is required. Open ${permissionUrl} in a browser, sign in to this same account and agree, then retry. Your original files are unchanged.`;

export async function isAiConsentExempt(userId: string): Promise<boolean> {
  const { data, error } = await createServiceClient().from("ai_consent_exemption").select("user_id").eq("user_id", userId).maybeSingle();
  return !error && !!data;
}

/** Fail closed on a missing grant, stale disclosure, revocation, or database failure. */
export async function hasAiConsent(userId: string, provider: AiProvider): Promise<boolean> {
  if (await isAiConsentExempt(userId)) return true;
  const { data, error } = await createServiceClient().from("ai_consent").select("version,revoked_at")
    .eq("user_id", userId).eq("provider", provider).maybeSingle();
  return !error && data?.version === AI_CONSENT_VERSION && data.revoked_at === null;
}

export async function requireAiConsent(userId: string, provider: AiProvider): Promise<void> {
  if (!await hasAiConsent(userId, provider)) throw new Error(AI_CONSENT_MESSAGE);
}

export async function hasPlatformAiConsent(userId: string): Promise<boolean> {
  if (await isAiConsentExempt(userId)) return true;
  const { data, error } = await createServiceClient().from("ai_consent").select("provider,version,revoked_at").eq("user_id", userId);
  return !error && Object.values(AI_PROVIDERS).every((provider) => data?.some((grant) =>
    grant.provider === provider.id && grant.version === AI_CONSENT_VERSION && grant.revoked_at === null));
}
