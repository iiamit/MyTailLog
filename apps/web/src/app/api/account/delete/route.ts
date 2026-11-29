import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { createServiceClient } from "@/lib/supabase/service";
import { removeBlobs } from "@/lib/storage";
import {
  RECENT_SIGN_IN_BEARER_MS,
  RECENT_SIGN_IN_MS,
  deleteAccount,
  parseDeletionRequest,
  requireRecentSignIn,
  sessionSignedInAt,
} from "@/lib/accountDeletion";

// POST /api/account/delete  { "confirm": "DELETE" }
// Deletes the caller's account and everything they own (App Store 5.1.1(v)).
// Online only. The user id comes from the caller's own session (bearer token or
// cookie); the service client is used only after that check. The session must
// have signed in recently (401 reauth_required otherwise): within 10 minutes for
// a web cookie session, within 24 hours for the apps' bearer token.
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  const supabase = await createSyncClient(req);
  // Verify exactly the token whose sign-in time is read below.
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ");
  const token = bearer
    ? auth.slice(7).trim()
    : (await supabase.auth.getSession()).data.session?.access_token;
  if (!token) return NextResponse.json({ error: "Not signed in.", code: "unauthorized" }, { status: 401 });
  const {
    data: { user },
  } = await supabase.auth.getUser(token);
  if (!user) return NextResponse.json({ error: "Not signed in.", code: "unauthorized" }, { status: 401 });

  const recent = requireRecentSignIn(
    sessionSignedInAt(token, user),
    Date.now(),
    bearer ? RECENT_SIGN_IN_BEARER_MS : RECENT_SIGN_IN_MS,
  );
  if ("error" in recent) return NextResponse.json({ error: recent.error, code: recent.code }, { status: recent.status });

  // JSON only: a cross-site form can't send it without a CORS preflight.
  const isJson = req.headers.get("content-type")?.toLowerCase().startsWith("application/json");
  const parsed = parseDeletionRequest(isJson ? await req.json().catch(() => null) : null);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error, code: parsed.code }, { status: parsed.status });

  const result = await deleteAccount(createServiceClient(), user.id, removeBlobs);
  if ("error" in result) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  return NextResponse.json(result);
}
