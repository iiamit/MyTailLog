import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { extractPage } from "@/lib/extraction/pipeline";
import { prepareAi, runWithAiContext, logAiUsage, reserveAiCall, releaseAiReservation, aiBudgetMessage } from "@/lib/extraction/aiContext";

// The vision call plus adaptive thinking can take a while; give it headroom.
// Node runtime is required (Buffer, the Anthropic SDK) — not Edge.
export const runtime = "nodejs";
// maxDuration is a Vercel-only hint. Self-hosted on Cloud Run / Firebase App
// Hosting it's ignored — the Cloud Run request timeout applies (default 300s),
// which comfortably covers extraction. On Vercel Hobby this is capped to 60.
export const maxDuration = 300;

export async function POST(
  req: Request,
  { params }: { params: Promise<{ pageId: string }> },
) {
  const { pageId } = await params;

  // Bearer (native app) or cookie (browser) — createSyncClient does both.
  const supabase = await createSyncClient(req);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }

  // RLS scopes this to the owner; a page on someone else's aircraft returns no row.
  const { data: page } = await supabase
    .from("page")
    .select("id, aircraft_id, logbook_id, storage_path, is_handwritten")
    .eq("id", pageId)
    .single();

  if (!page) {
    return NextResponse.json({ error: "Page not found." }, { status: 404 });
  }

  // Gate the PAID extraction on edit access — a read-only viewer can see the page
  // but must not be able to spend an AI call (the extracted rows would no-op under
  // RLS anyway). Check before prepareAi / the model call.
  const { data: canEdit } = await supabase.rpc("can_edit_aircraft", { target_aircraft: page.aircraft_id });
  if (!canEdit) {
    return NextResponse.json({ error: "You don't have edit access to this aircraft." }, { status: 403 });
  }

  // Re-read through the server queue (09 §4.1, "Crop and re-read"): the reader
  // worker reads it on the caller's allowance. Without `queue` the old
  // synchronous read stays, for the Capacitor app and the v1 screens.
  const body = (await req.json().catch(() => null)) as { queue?: unknown } | null;
  if (body?.queue === true) {
    const { error } = await supabase.from("page")
      .update({ extraction_status: "queued", queued_by: user.id, read_attempts: 0, read_after: null, extraction_error: null })
      .eq("id", page.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ status: "queued" });
  }

  const gate = await prepareAi(supabase, user.id);
  if ("error" in gate) {
    return NextResponse.json({ error: gate.error, code: gate.code }, { status: gate.status });
  }

  // Atomically claim a budget slot right before the paid call (closes the
  // check-then-act race in prepareAi). Released in the finally below.
  const reservationId = await reserveAiCall(user.id, gate.ownKey, gate.provider);
  if (!reservationId) {
    return NextResponse.json({ error: aiBudgetMessage(gate.ownKey) }, { status: 429 });
  }

  try {
    const result = await runWithAiContext(
      {
        userId: user.id, provider: gate.provider,
        apiKey: gate.apiKey,
        onUsage: (u) => logAiUsage(user.id, "extract", u, gate.ownKey),
      },
      () => extractPage(supabase, page),
    );
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Extraction failed.";
    if (message === "Page reading changed; discard the old result") {
      return NextResponse.json({ error: "This page is already being read. Wait for it to finish before reading it again." }, { status: 409 });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    await releaseAiReservation(reservationId);
  }
}
