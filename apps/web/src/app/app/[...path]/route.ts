import { NextResponse, type NextRequest } from "next/server";
import { appLinkToWeb } from "@/lib/legacyLinks";
import { publicOrigin } from "@/lib/publicOrigin";

/**
 * App links (`https://…/app/…`, 09 §4.9) opened where the app is not installed: a 307 to the matching web route
 * (03 §10.3). The web route does its own sign-in check, and an owner on the current design is sent on to its page.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const to = appLinkToWeb(path.map(encodeURIComponent).join("/"), request.nextUrl.searchParams);
  return NextResponse.redirect(new URL(to, publicOrigin(request)), 307);
}
