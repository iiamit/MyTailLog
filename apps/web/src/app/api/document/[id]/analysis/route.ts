import { NextResponse, after } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { readQueuedDocuments } from "@/lib/extraction/documentQueue";

export const runtime = "nodejs";
export const maxDuration = 300;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!uuid.test(id)) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  const db = await createSyncClient(req);
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in to read documents." }, { status: 401 });
  const { data: doc } = await db.from("document").select("aircraft_id").eq("id", id).maybeSingle();
  if (!doc) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  const [{ data: rows, error }, { data: canEdit }, events, entries, components] = await Promise.all([
    db.from("document_analysis").select("*").contains("source_document_ids", [id]).not("source_document_id", "is", null).order("created_at", { ascending: false }).limit(1),
    db.rpc("can_edit_aircraft", { target_aircraft: doc.aircraft_id }),
    db.from("aircraft_event").select("*").contains("source_document_ids", [id]).order("event_date", { ascending: false }),
    db.from("log_entry").select("id,entry_date,description,work_performed").eq("aircraft_id", doc.aircraft_id).eq("owner_confirmed", true).order("entry_date", { ascending: false }).limit(400),
    db.from("component").select("id,name,make,model,part_number,serial_number,updated_at,install_date,removal_date,is_installed,component_kind,category").eq("aircraft_id", doc.aircraft_id).order("name"),
  ]);
  if (error || events.error || entries.error || components.error) return NextResponse.json({ error: "Document history could not be loaded. Try again." }, { status: 503 });
  return NextResponse.json({ analysis: rows?.[0] ?? null, events: events.data ?? [], entries: (entries.data ?? []).map((entry) => ({ id: entry.id, entry_date: entry.entry_date, title: (entry.description || entry.work_performed || "Logbook entry").slice(0, 120) })), components: components.data ?? [], canEdit: canEdit === true }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!uuid.test(id)) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  const db = await createSyncClient(req);
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in to read documents." }, { status: 401 });
  const body = await req.json().catch(() => null);
  if (!body || !["start", "reread", "retry", "cancel"].includes(body.action ?? "start") ||
    (body.revision != null && (!Number.isInteger(body.revision) || body.revision < 1)) ||
    (body.documents != null && (!Array.isArray(body.documents) || body.documents.length > 20 || !body.documents.every((v: unknown) => typeof v === "string" && uuid.test(v))))) {
    return NextResponse.json({ error: "Choose up to 20 source documents and try again." }, { status: 400 });
  }
  const { data, error } = await db.rpc("queue_document_analysis", {
    p_document: id, p_documents: body.documents ?? undefined, p_action: body.action ?? "start", p_base_revision: body.revision ?? undefined,
  });
  if (error) return NextResponse.json({ error: error.code === "42501" ? "Only an aircraft editor can read these documents." : "The document changed. Reload it before trying again." },
    { status: error.code === "42501" ? 403 : error.code === "P0002" ? 404 : 409 });
  const analysis = data as { id?: string; state?: string } | null;
  if (analysis?.id && analysis.state === "queued") after(async () => {
    try { await readQueuedDocuments(90_000, analysis.id); }
    catch { console.error("Document worker will resume from the reading queue."); }
  });
  return NextResponse.json({ analysis }, { status: analysis?.state === "queued" ? 202 : 200 });
}
