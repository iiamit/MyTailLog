import { createServiceClient } from "@/lib/supabase/service";
import { sampleRoomPath } from "@/lib/sampleRoom";
import { publicOrigin } from "@/lib/publicOrigin";

// GET /sample-room: the public sample record room for N734DM (GRO-06). A stable address for the home page and /demo;
// the room behind it is renewed by the daily cron (lib/sampleRoom.ts), so this redirects to the newest live one, or
// to /demo when there is none. No session is read and nothing is written; the room page itself is the boundary.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  let path: string | null = null;
  try {
    path = await sampleRoomPath(createServiceClient());
  } catch {
    path = null;
  }
  const res = Response.redirect(new URL(path ?? "/demo", publicOrigin(req)), 307);
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  return new Response(null, { status: 307, headers });
}
