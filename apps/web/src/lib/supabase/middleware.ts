import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { Database } from "@/lib/database.types";
import { createServiceClient } from "@/lib/supabase/service";
import {
  SOURCE_COOKIE,
  SOURCE_MAX_AGE_S,
  decodeSource,
  encodeSource,
  isFreshAccount,
  sourceFromLanding,
} from "@/lib/signupSource";
import { publicOrigin } from "@/lib/publicOrigin";
import { classicDesignAvailable, DESIGN_COOKIE, THEME_COOKIE, UI_COOKIE, resolveDesign, v1ToV2, v2IndexRedirect, v2Rewrite, v2ToV1, type DesignPrefs } from "@/lib/uiV2";
import type { User } from "@supabase/supabase-js";
import { hasPlatformAiConsent } from "@/lib/extraction/aiConsent";

/**
 * Refreshes the Supabase auth session on every request and redirects
 * unauthenticated users away from protected routes. Called from middleware.ts.
 */
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // IMPORTANT: getUser() revalidates the token with Supabase — do not remove.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;
  const isProtected =
    pathname.startsWith("/dashboard") ||
    pathname.startsWith("/aircraft") ||
    pathname.startsWith("/profile") ||
    pathname.startsWith("/admin") ||
    pathname.startsWith("/hangar") ||
    pathname === "/developers" ||
    pathname.startsWith("/oauth/consent/") ||
    pathname === "/account" ||
    pathname.startsWith("/account/") || // not /account-deletion, which is public
    pathname.startsWith("/v2");

  if (!user && isProtected) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname.startsWith("/v2/") ? pathname.slice(3) : pathname);
    return withSourceCookie(request, NextResponse.redirect(url));
  }

  // New accounts must finish signup after password, magic-link or social authentication.
  // Existing accounts have a server-owned exemption; no client cookie or metadata can bypass this check.
  if (user && (isProtected || pathname.startsWith("/transfer/")) && !await hasPlatformAiConsent(user.id)) {
    const url = request.nextUrl.clone();
    url.pathname = "/ai-permission";
    url.search = "";
    url.searchParams.set("next", pathname + request.nextUrl.search);
    const redirected = NextResponse.redirect(url);
    redirected.headers.set("Cache-Control", "private, no-store");
    response.cookies.getAll().forEach((cookie) => redirected.cookies.set(cookie));
    return redirected;
  }

  if (user && request.cookies.has(SOURCE_COOKIE)) {
    await claimSource(user.id, user.created_at, request.cookies.get(SOURCE_COOKIE)?.value);
    response.cookies.delete(SOURCE_COOKIE);
    return withUiV2(request, response, supabase, user);
  }

  return user ? withUiV2(request, response, supabase, user) : withSourceCookie(request, response);
}

/**
 * The new design serves the /v2 tree at the same URLs and moves today's routes to their new homes for the selected design.
 * Which design a signed-in owner gets is their saved choice (profile.preferences, cached in a cookie), else the
 * server default, else the new-account default (resolveDesign). `?ui=v1` on one request shows the current design
 * for that page (the v2 shell links there for screens it doesn't cover yet). Owners who switched back are sent from
 * new-only URLs to their v1 page.
 */
export async function withUiV2(request: NextRequest, response: NextResponse, supabase: ReturnType<typeof createServerClient<Database>>, user: User) {
  const { pathname, searchParams } = request.nextUrl;
  // A web layout preference never changes native APIs, OAuth, or public shared records.
  if (!/^\/(?:dashboard|aircraft|profile|hangar|account|v2)(?:\/|$)/.test(pathname)) return response;
  const design = await resolveDesign({
    userId: user.id,
    accountCreatedAt: user.created_at,
    cache: request.cookies.get(DESIGN_COOKIE)?.value,
    legacy: request.cookies.get(UI_COOKIE)?.value,
    theme: request.cookies.get(THEME_COOKIE)?.value,
    loadPrefs: async () => {
      const { data, error } = await supabase.from("profile").select("preferences").eq("id", user.id).maybeSingle();
      return error ? undefined : ((data?.preferences ?? null) as DesignPrefs | null);
    },
    // Copies a choice made before it moved to the profile. Column grant 0028 lets the owner update preferences.
    savePrefs: async (patch) => {
      const { data, error } = await supabase.from("profile").select("preferences").eq("id", user.id).maybeSingle();
      if (error || !data) return false;
      const next = { ...((data.preferences ?? {}) as Record<string, unknown>), ...patch };
      const { error: upError } = await supabase.from("profile").update({ preferences: next as never }).eq("id", user.id);
      return !upError;
    },
  });
  // The page rendered by this request reads the theme too, so pass the fresh cookies on with it.
  const changed = design.set.length > 0 || design.remove.length > 0;
  for (const c of design.set) request.cookies.set(c.name, c.value);
  for (const name of design.remove) request.cookies.delete(name);
  const finish = (res: NextResponse) => {
    if (res !== response) response.cookies.getAll().forEach((c) => res.cookies.set(c));
    for (const c of design.set)
      res.cookies.set(c.name, c.value, { maxAge: c.maxAge, httpOnly: c.httpOnly, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
    for (const name of design.remove) res.cookies.delete(name);
    return res;
  };
  const passThrough = () => finish(changed ? NextResponse.next({ request }) : response);
  const redirectTo = (to: string) => {
    // The account may switch designs again; a cached permanent redirect can loop against the way back.
    const redirected = NextResponse.redirect(new URL(to, publicOrigin(request)), 307);
    redirected.headers.set("Cache-Control", "private, no-store");
    return finish(redirected);
  };
  if (!design.v2) {
    const back = v2ToV1(pathname, searchParams);
    if (!back) return passThrough();
    // Distinct URL also avoids permanent redirects cached by builds released before this policy.
    const classic = new URL(back, publicOrigin(request));
    classic.searchParams.set("ui", "v1");
    return redirectTo(classic.toString());
  }
  if (classicDesignAvailable() && searchParams.get("ui") === "v1") return passThrough();
  const moved = v1ToV2(pathname, searchParams);
  if (moved) return redirectTo(moved);
  const index = v2IndexRedirect(pathname);
  if (index) return redirectTo(`${index}${request.nextUrl.search}`);
  const target = v2Rewrite(pathname);
  if (!target) return passThrough();
  const url = request.nextUrl.clone();
  url.pathname = target;
  return finish(NextResponse.rewrite(url, { request }));
}

/** First touch: set mtl_src for an anonymous visitor from a tagged link or another site. */
function withSourceCookie(request: NextRequest, response: NextResponse) {
  // A record room's visitor is attributed by its footer link (?ref=record-room), not the mail client that opened /r.
  if (request.cookies.has(SOURCE_COOKIE) || request.nextUrl.pathname.startsWith("/r/") || request.nextUrl.pathname.startsWith("/m/")) return response;
  const source = sourceFromLanding(request.nextUrl, request.headers.get("referer"), request.nextUrl.hostname);
  if (source) {
    response.cookies.set(SOURCE_COOKIE, encodeSource(source), {
      maxAge: SOURCE_MAX_AGE_S,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
    });
  }
  return response;
}

/**
 * Copy the cookie onto a brand-new profile. Service role: signup_source is not
 * user-writable (0066). Never blocks the request on failure.
 */
async function claimSource(userId: string, createdAt: string | undefined, value: string | undefined) {
  const source = decodeSource(value);
  if (!source || !isFreshAccount(createdAt)) return;
  try {
    await createServiceClient()
      .from("profile")
      .update({ signup_source: source })
      .eq("id", userId)
      .is("signup_source", null);
  } catch (e) {
    console.error("signup source claim failed", e);
  }
}
