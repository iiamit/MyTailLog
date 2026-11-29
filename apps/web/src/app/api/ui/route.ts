import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { handleUiChoice } from "@/lib/uiChoice";

/**
 * POST /api/ui (form: design=v2|v1, theme=system|light|dark, next=/path) — "Try the new design" / "Switch back"
 * and the appearance setting. The choice is saved in profile.preferences so it follows the owner to every browser
 * and device; the cookies are only a cache of it (lib/uiV2 resolveDesign). Signed out, the browser keeps the
 * choice and the profile takes it over at the next signed-in request. Then 303 back to a same-origin page.
 *
 * GET changes nothing: a link on another site must not be able to flip anyone's design.
 */
export async function GET() {
  return new NextResponse("Use POST to change the design or appearance.", { status: 405, headers: { Allow: "POST" } });
}

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  return handleUiChoice(request, {
    user: async () => (await supabase.auth.getUser()).data.user,
    // Column grant 0028 lets the owner update `preferences`; RLS limits it to their row. Merges, so reminder
    // settings are kept.
    savePrefs: async (userId, patch) => {
      const { data, error } = await supabase.from("profile").select("preferences").eq("id", userId).maybeSingle();
      if (error || !data) return false;
      const next = { ...((data.preferences ?? {}) as Record<string, unknown>), ...patch };
      const { error: upError } = await supabase.from("profile").update({ preferences: next as never }).eq("id", userId);
      return !upError;
    },
  });
}
