import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { publicOrigin } from "@/lib/publicOrigin";
import { safeNext } from "@/lib/uiV2";

/**
 * Exchanges the magic-link / OAuth code for a session, then redirects to the
 * originally requested page (or the hangar).
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  // Only relative in-app paths (no open redirects), through the same guard as every other redirect.
  const next = safeNext(searchParams.get("next"), "/hangar");

  const origin = publicOrigin(request);

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  if (next.startsWith("/profile") && searchParams.has("error")) {
    return NextResponse.redirect(`${origin}/profile?identity=error`);
  }
  return NextResponse.redirect(`${origin}/login?error=auth`);
}
