import { publicOrigin } from "@/lib/publicOrigin";
import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { createServiceClient } from "@/lib/supabase/service";
import { AI_CONSENT_VERSION, AI_PROVIDERS, hasAiConsent, isAiConsentExempt } from "@/lib/extraction/aiConsent";

export const runtime = "nodejs";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

async function state(req: Request) {
  const supabase = await createSyncClient(req);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { response: json({ error: "Not signed in." }, 401) };
  const providers = Object.values(AI_PROVIDERS);
  const exempt = await isAiConsentExempt(user.id);
  return { user, providers, exempt, consented: exempt || (await Promise.all(providers.map((provider) => hasAiConsent(user.id, provider.id)))).every(Boolean) };
}

export async function GET(req: Request) {
  const s = await state(req);
  if (s.response) return s.response;
  return json({ userId: s.user.id, version: AI_CONSENT_VERSION, providers: s.providers, exempt: s.exempt, consented: s.consented });
}

export async function PUT(req: Request) {
  const origin = req.headers.get("origin");
  if (origin && origin !== publicOrigin(req)) return json({ error: "Unrecognized request origin." }, 403);
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return json({ error: "Expected a JSON permission request." }, 415);
  const s = await state(req);
  if (s.response) return s.response;
  const body = await req.json().catch(() => null);
  if (!body || body.userId !== s.user.id || typeof body.granted !== "boolean" || body.version !== AI_CONSENT_VERSION || !Array.isArray(body.providers) ||
    body.providers.length !== s.providers.length || !s.providers.every((provider) => body.providers.includes(provider.id))) {
    return json({ error: "Account, AI provider or disclosure changed. Reload AI permission before continuing." }, 409);
  }
  const { error } = await createServiceClient().rpc("set_ai_consent", {
    p_user_id: s.user.id, p_version: AI_CONSENT_VERSION, p_granted: body.granted,
  });
  if (error) return json({ error: "AI permission could not be saved. Please try again." }, 503);
  return json({ userId: s.user.id, version: AI_CONSENT_VERSION, providers: s.providers, exempt: body.granted ? s.exempt : false, consented: body.granted && s.providers.length > 0 });
}
