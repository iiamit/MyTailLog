import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await createSyncClient(req);
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in to review documents." }, { status: 401 });
  const body = await req.json().catch(() => null);
  if (!body || !Number.isInteger(body.revision) || body.revision < 1 || !Array.isArray(body.reviews) ||
    body.reviews.length < 1 || body.reviews.length > 100 || JSON.stringify(body).length > 200_000) {
    return NextResponse.json({ error: "Choose findings to review and try again." }, { status: 400 });
  }
  const { data: doc } = await db.from("document").select("aircraft_id").eq("id", id).maybeSingle();
  if (!doc) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  const { data: analyses, error: loadError } = await db.from("document_analysis").select("id")
    .contains("source_document_ids", [id]).not("source_document_id", "is", null).order("created_at", { ascending: false }).limit(1);
  if (loadError || !analyses?.[0]) return NextResponse.json({ error: "Read this document before reviewing its findings." }, { status: 409 });
  const { data, error } = await db.rpc("review_document_analysis", { p_id: analyses[0].id, p_revision: body.revision, p_reviews: body.reviews });
  if (error) return NextResponse.json({ error: error.code === "42501" ? "Only an aircraft editor can accept findings." : "This finding changed or needs a valid date and source. Reload the read and check your changes." },
    { status: error.code === "42501" ? 403 : 409 });
  return NextResponse.json({ analysis: data });
}
