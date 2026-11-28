import { createSyncClient } from "@/lib/supabase/sync";
import { getBlob } from "@/lib/storage";
import { userFileResponse } from "@/lib/userFile";

export const runtime = "nodejs";

// Serve a stored document (Records Vault / entry attachment) through the app
// with a stable, cacheable URL — same egress-saving pattern as the page-image
// route. Access is enforced by RLS: the document SELECT only returns a row for
// aircraft the signed-in user can access, so a stranger gets 404. `?download`
// forces a save-as. How the browser treats the bytes is decided by the bytes
// (lib/userFile.ts), never by the editable mime_type.
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const supabase = await createSyncClient(req);
  const { data: doc } = await supabase
    .from("document")
    .select("aircraft_id, storage_path, file_name")
    .eq("id", id)
    .single();
  if (!doc || !doc.storage_path) return new Response("Not found", { status: 404 });

  const blob = await getBlob(doc.storage_path, doc.aircraft_id);
  if (!blob) return new Response("Not found", { status: 404 });

  return userFileResponse(blob.data, {
    fileName: doc.file_name || "document",
    download: new URL(req.url).searchParams.get("download") != null,
    cacheControl: "private, max-age=604800, immutable",
  });
}
