import { ownerAccess, ownerError } from "@/lib/owner/access";
import { getBlob } from "@/lib/storage";
import { userFileResponse } from "@/lib/userFile";
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; item: string }> },
) {
  const { id, item } = await params,
    a = await ownerAccess(req, id);
  if (a.response) return a.response;
  const { data, error } = await a.supabase
    .from("aircraft_inbox")
    .select("storage_path,mime_type,file_name")
    .eq("aircraft_id", id)
    .eq("id", item)
    .maybeSingle();
  if (error) return ownerError(new Error("Could not load source."), 503);
  if (!data) return ownerError(new Error("Source not found."), 404);
  const blob = await getBlob(data.storage_path, id);
  if (!blob)
    return ownerError(
      new Error("Source is temporarily unavailable. Retry shortly."),
      503,
    );
  // Always a download: owner-private originals (invoices) are never rendered on our origin.
  return userFileResponse(blob.data, { fileName: data.file_name, download: true, cacheControl: "private, no-store" });
}
