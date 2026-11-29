import { roomDossier } from "@/lib/share/roomView";
import { dossierPdf, pdfResponse } from "@/lib/pdf/render";
import { roomShare } from "@/lib/share/room";

// GET /r/{token}/dossier → the pre-buy dossier PDF (W-SHARE-03) when the room includes it. No account. Built from
// the room's logbooks only, and without the owner's gap explanations unless the room includes the gaps note.
export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const r = await roomShare(req, (await params).token, "dossier");
  if (r instanceof Response) return r;
  const m = roomDossier(r.share, r.room);
  if (!m) return new Response("Not found", { status: 404 });
  return pdfResponse(await dossierPdf(m), `${m.tail}-pre-buy-dossier.pdf`);
}
