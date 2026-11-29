import { NextResponse } from "next/server";
import { createSyncClient } from "@/lib/supabase/sync";
import { loadAnnualPacket } from "@/lib/annualPacketLoad";
import { PACKET_MAX_BYTES } from "@/lib/annualPacket";
import { annualArchive } from "@/lib/annualArchive";
import type { PacketEvidence } from "@/lib/annualPacket";
import { handoffFiles, handoffPreface, handoffSummaryOptions, isHandoffAudience, presetEvidence } from "@/lib/handoff";
import { buildDossier, buildSummary, summaryText } from "@/lib/share/model";
import { dossierPdf, summaryPdf } from "@/lib/pdf/render";
import { blobSize, getBlob } from "@/lib/storage";

// GET /api/aircraft/{id}/handoff?audience=buyer|insurer → GRO-14's evidence ZIP for that hand-off preset: the
// preset's PDF (the pre-buy dossier for a buyer, the maintenance summary for an insurer) at the root, a README index,
// manifest.json and the preset's documents. The IA's ZIP is the annual packet, where the owner picks the scans
// (POST /api/aircraft/{id}/annual-packet). Reads through RLS as the caller, like the generators it reuses; blob reads
// go only to storage paths that RLS returned for this aircraft.
export const runtime = "nodejs";
export const maxDuration = 300;
const headers = { "Cache-Control": "private, no-store" };
/** Room left in the ZIP for the PDF, README and manifest. */
const OVERHEAD = 5 * 1024 * 1024;
/** Storage stats run this many at a time. Each one also proves the blob is there, so a gone file is counted, not fatal. */
const SIZE_CHECKS = 8;

/** Each source's stored size, in order (null when the blob is gone). */
async function sizes(sources: PacketEvidence[], path: (e: PacketEvidence) => string, aircraftId: string) {
  const out: (number | null)[] = new Array(sources.length).fill(null);
  let next = 0;
  async function worker() {
    while (next < sources.length) {
      const i = next++;
      out[i] = await blobSize(path(sources[i]), aircraftId);
    }
  }
  await Promise.all(Array.from({ length: Math.min(SIZE_CHECKS, sources.length) }, worker));
  return out;
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const client = await createSyncClient(req);
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in.", code: "unauthorized" }, { status: 401, headers });
  const audience = new URL(req.url).searchParams.get("audience");
  if (!isHandoffAudience(audience) || audience === "ia")
    return NextResponse.json(
      { error: "Choose a buyer or an insurer. The IA's ZIP is the annual packet, where you pick the scans.", code: "bad_audience" },
      { status: 400, headers },
    );
  try {
    const loaded = await loadAnnualPacket(client, id, user.id);
    if (!loaded) return NextResponse.json({ error: "Aircraft not found.", code: "not_found" }, { status: 404, headers });
    const { packet, paths, share } = loaded;
    const picked = presetEvidence(audience, packet.evidence);
    const pathOf = (source: PacketEvidence) => paths.get(`${source.kind}:${source.id}`)!;
    // Keep the download under the packet limit: files past it are left out and named in the README, not failed.
    const chosen: PacketEvidence[] = [];
    let bytes = 0;
    let overLimit = 0;
    let missing = 0;
    const known = await sizes(picked.chosen, pathOf, id);
    picked.chosen.forEach((source, i) => {
      const size = known[i];
      if (size == null) { missing++; return; }
      if (bytes + size > PACKET_MAX_BYTES - OVERHEAD) { overLimit++; return; }
      bytes += size;
      chosen.push(source);
    });
    // The preset's own summary, not the annual packet's: no squawks unless the preset's link shows them, no reporters,
    // no annual warnings or AD rationale, and no names of pages or documents outside the preset.
    const summary = buildSummary(share, handoffSummaryOptions(audience));
    const pdf =
      audience === "buyer"
        ? await dossierPdf(buildDossier(share))
        : await summaryPdf(summary);
    const files = handoffFiles(audience, packet.tail);
    const preface = handoffPreface(audience, packet.tail, {
      included: chosen.length,
      omitted: picked.omitted + overLimit,
      unavailable: picked.unavailable + missing,
    });
    return new Response(
      annualArchive(packet, pdf, chosen, async (source) => {
        const blob = await getBlob(pathOf(source), id);
        return blob?.data ?? null;
      }, {
        pdfName: files.pdf,
        preface,
        body: [summaryText(summary), "", `Generated: ${packet.generatedAt}`, `Records evaluated on: ${packet.cutoff}`].join("\n"),
        manifest: { tail: packet.tail, generatedAt: packet.generatedAt, cutoff: packet.cutoff, audience, pdf: files.pdf },
      }),
      {
        headers: {
          ...headers,
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${files.zip}"`,
        },
      },
    );
  } catch (err) {
    console.error("[handoff] failed", err);
    return NextResponse.json({ error: "We could not make the ZIP right now. Try again.", code: "handoff_failed" }, { status: 500, headers });
  }
}
