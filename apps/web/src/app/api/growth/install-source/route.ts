import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { createServiceClient } from "@/lib/supabase/service";
import { STORE_CLAIM_WINDOW_MS, isFreshAccount, sourceFromStore } from "@/lib/signupSource";

/**
 * GRO-12: POST { store: "play", utm_source, utm_medium?, utm_campaign? } — the campaign of the store link a phone was
 * installed from (Android reads Play's install referrer once). It lands on profile.signup_source, the field the web's
 * first-touch tags fill and the admin sources table reads, beside the heard-about answer.
 *
 * First touch wins, as on the web: only an account under a day old is attributed, and only while signup_source is
 * still empty, so signing an existing account in on a new phone, or a second phone, never changes the source. Every
 * accepted shape answers 204 whether or not it was recorded, so the phone sends once and stops. signup_source is not
 * user-writable (0066), so the write uses the service role, scoped to the caller's own row.
 */
export async function POST(request: Request) {
  const supabase = await createSyncClient(request);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || typeof (body as { store?: unknown }).store !== "string")
    return NextResponse.json({ error: "Name the store." }, { status: 400 });
  const source = sourceFromStore(body);
  if (!source || !isFreshAccount(user.created_at, Date.now(), STORE_CLAIM_WINDOW_MS)) return new NextResponse(null, { status: 204 });

  const { error } = await createServiceClient()
    .from("profile")
    .update({ signup_source: source })
    .eq("id", user.id)
    .is("signup_source", null);
  if (error) {
    console.error("[install-source] save failed", error.message);
    return NextResponse.json({ error: "Could not save the install source." }, { status: 500 });
  }
  return new NextResponse(null, { status: 204 });
}
