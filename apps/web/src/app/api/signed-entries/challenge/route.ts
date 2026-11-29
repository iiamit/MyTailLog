import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { issueSigningChallenge, NO_SIGNING_ACCESS } from "@/lib/entry-signing-challenge";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const db = await createSyncClient(req);
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const result = await issueSigningChallenge(db, user, await req.json().catch(() => null));
  const status = !("error" in result) ? 200 : result.error === NO_SIGNING_ACCESS ? 403 : 400;
  return NextResponse.json(result, { status, headers: { "Cache-Control": "no-store" } });
}
