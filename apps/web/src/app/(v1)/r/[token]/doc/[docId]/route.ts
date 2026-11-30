import { getBlob } from "@/lib/storage";
import { userFileResponse } from "@/lib/userFile";
import { openRoom, roomDocument, logRoomView, roomRateLimited, visitorOf } from "@/lib/recordRoom";

export const runtime = "nodejs";

// A Vault document inside a record room. Mirrors /api/document/[id]: the bytes
// decide the type, only PDF/JPEG/PNG/WebP render inline, anything else downloads.
export async function GET(req: Request, { params }: { params: Promise<{ token: string; docId: string }> }) {
  const { token, docId } = await params;
  const visitor = visitorOf(req.headers);
  const wait = await roomRateLimited(visitor);
  if (wait) return new Response("Too many requests", { status: 429, headers: { "retry-after": String(wait) } });
  const room = await openRoom(token);
  const doc = room && (await roomDocument(room, docId));
  if (!room || !doc?.storage_path) return new Response("Not found", { status: 404 });

  const blob = await getBlob(doc.storage_path, doc.aircraft_id);
  if (!blob) return new Response("Not found", { status: 404 });
  await logRoomView(room, `/doc/${docId}`, visitor, `document:${docId}`);

  return userFileResponse(blob.data, { fileName: doc.file_name || "document", cacheControl: "private, no-store" });
}
