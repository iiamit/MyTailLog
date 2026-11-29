import { roomSummary } from "@/lib/share/roomView";
import { summaryPdf, pdfResponse } from "@/lib/pdf/render";
import { roomShare } from "@/lib/share/room";

// GET /r/{token}/summary → the maintenance summary PDF (W-SHARE-04) when the room includes it. No account.
export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const r = await roomShare(req, (await params).token, "summary");
  if (r instanceof Response) return r;
  const m = roomSummary(r.share, r.room);
  if (!m) return new Response("Not found", { status: 404 });
  return pdfResponse(await summaryPdf(m), `${m.tail}-maintenance-summary.pdf`);
}
