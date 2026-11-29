import { getBlob } from "@/lib/storage";
import { userFileResponse } from "@/lib/userFile";
import { createServiceClient } from "@/lib/supabase/service";
import { linkPhoto, openLink } from "@/lib/mechanicLink";
import { mechanicLinkPhotoRateLimited } from "@/lib/publicLinkGate";

export const runtime = "nodejs";

// A squawk photo inside a mechanic link. The link (not RLS) authorizes it, and nothing is cached:
// revoking a link must stop the next request (as /r/[token]/page/[pageId]).
export async function GET(req: Request, { params }: { params: Promise<{ token: string; photoId: string }> }) {
  const { token, photoId } = await params;
  // A per-visitor limit (lib/publicLinkGate.ts), its own bucket so a page full of thumbnails stays within it, before
  // the token lookup.
  const wait = await mechanicLinkPhotoRateLimited(req.headers);
  if (wait) return new Response("Too many requests", { status: 429, headers: { "retry-after": String(wait), "cache-control": "private, no-store" } });
  const svc = createServiceClient();
  const link = await openLink(svc, token);
  const photo = link && (await linkPhoto(svc, link, photoId));
  if (!photo) return new Response("Not found", { status: 404 });
  const thumb = new URL(req.url).searchParams.get("thumb") != null;
  const blob = await getBlob(thumb && photo.thumbnail_path ? photo.thumbnail_path : photo.storage_path, photo.aircraft_id);
  if (!blob) return new Response("Not found", { status: 404 });
  return userFileResponse(blob.data, { fileName: "squawk-photo", cacheControl: "private, no-store" });
}
