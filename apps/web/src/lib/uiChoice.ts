import { NextResponse, type NextRequest } from "next/server";
import { publicOrigin } from "@/lib/publicOrigin";
import {
  DESIGN_CACHE_MAX_AGE_S,
  DESIGN_COOKIE,
  THEME_COOKIE,
  UI_COOKIE,
  UI_COOKIE_MAX_AGE_S,
  designCacheValue,
  parseChoice,
  parseTheme,
  pendingChoice,
  safeNext,
  type DesignChoice,
  type Theme,
} from "@/lib/uiV2";

// POST /api/ui (app/api/ui/route.ts): saving the design and appearance choice. Kept out of the route file so it
// can be tested without a Supabase session.

export type UiChoiceDeps = {
  /** The signed-in user, or null. */
  user: () => Promise<{ id: string } | null>;
  /** Merge into profile.preferences; resolves false when the write failed. */
  savePrefs: (userId: string, patch: { ui_design?: DesignChoice; ui_theme?: Theme }) => Promise<boolean>;
};

/** A cross-site form must not change anyone's choice (Fetch Metadata, then Origin for older browsers). */
function sameOrigin(request: NextRequest): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none";
  const origin = request.headers.get("origin");
  return !origin || origin === publicOrigin(request);
}

export async function handleUiChoice(request: NextRequest, deps: UiChoiceDeps): Promise<NextResponse> {
  if (!sameOrigin(request)) return new NextResponse("Cross-site request refused.", { status: 403 });
  const form = await request.formData().catch(() => null);
  const design = parseChoice(form?.get("design"));
  const themeRaw = form?.get("theme");
  const theme = typeof themeRaw === "string" ? parseTheme(themeRaw) : null;
  if (!design && !theme) return new NextResponse("Choose a design or an appearance.", { status: 400 });

  const next = form?.get("next");
  const res = NextResponse.redirect(new URL(safeNext(typeof next === "string" ? next : null), publicOrigin(request)), 303);
  const opts = (maxAge: number, httpOnly = false) => ({
    maxAge,
    httpOnly,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
  });

  const user = await deps.user().catch(() => null);
  const patch: { ui_design?: DesignChoice; ui_theme?: Theme } = {};
  if (design) patch.ui_design = design;
  if (theme) patch.ui_theme = theme;
  const saved = user ? await deps.savePrefs(user.id, patch).catch(() => false) : false;
  if (user && !saved) console.error("ui choice: profile.preferences write failed");

  if (design) {
    if (user && saved) {
      res.cookies.set(DESIGN_COOKIE, designCacheValue(design, user.id), opts(DESIGN_CACHE_MAX_AGE_S, true));
      res.cookies.delete(UI_COOKIE);
    } else {
      // Signed out, or the profile write failed: the browser holds the choice, marked as newer than the profile,
      // and the next signed-in request copies it over the saved one (resolveDesign). An explicit v1, not a deleted
      // cookie, so Switch back sticks.
      res.cookies.set(UI_COOKIE, pendingChoice(design), opts(UI_COOKIE_MAX_AGE_S));
      res.cookies.delete(DESIGN_COOKIE);
    }
  }
  if (theme) res.cookies.set(THEME_COOKIE, theme, opts(UI_COOKIE_MAX_AGE_S));
  return res;
}
