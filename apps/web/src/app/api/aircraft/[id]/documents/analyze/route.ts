import { NextResponse, after } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { readQueuedDocuments } from "@/lib/extraction/documentQueue";

/** Bounded owner-requested backfill. Do not load original files until a worker claims a read. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await createSyncClient(req);
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in to read documents." }, { status: 401 });
  const { data: canEdit } = await db.rpc("can_edit_aircraft", { target_aircraft: id });
  if (!canEdit) return NextResponse.json({ error: "Only an aircraft editor can read documents." }, { status: 403 });
  const covered = new Set<string>();
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.from("document_analysis").select("source_document_ids").eq("aircraft_id", id)
      .not("source_document_id", "is", null).order("id").range(offset, offset + 999);
    if (error) return NextResponse.json({ error: "Reading status could not be loaded. Try again." }, { status: 503 });
    for (const row of data ?? []) for (const source of row.source_document_ids) covered.add(source);
    if (!data || data.length < 1000) break;
  }
  const pending: { id: string; size_bytes: number | null }[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.from("document").select("id,size_bytes").eq("aircraft_id", id).in("type", ["form_337", "other"]).in("mime_type", ["application/pdf", "image/jpeg", "image/png", "image/webp"])
      .order("id").range(offset, offset + 999);
    if (error) return NextResponse.json({ error: "Documents could not be loaded. Try again." }, { status: 503 });
    pending.push(...(data ?? []).filter((doc) => !covered.has(doc.id)));
    if (!data || data.length < 1000) break;
  }
  let queued = 0;
  // Read bounded groups together so separately uploaded fronts and continuation sheets can be recognized.
  const group: string[] = [];
  let bytes = 0;
  for (const doc of pending.slice(0, 20)) {
    if (group.length && bytes + (doc.size_bytes ?? 0) > 25 * 1024 * 1024) break;
    group.push(doc.id); bytes += doc.size_bytes ?? 0;
  }
  if (group.length) {
    const result = await db.rpc("queue_document_analysis", { p_document: group[0], p_documents: group });
    if (result.error) return NextResponse.json({ error: "Documents could not be queued. Open a document to check its reading group.", queued }, { status: 409 });
    queued = group.length;
  }
  if (queued) after(async () => { try { await readQueuedDocuments(90_000); } catch { console.error("Document backfill will resume from the reading queue."); } });
  return NextResponse.json({ queued, remaining: Math.max(0, pending.length - queued) });
}
export const runtime = "nodejs";
export const maxDuration = 300;
