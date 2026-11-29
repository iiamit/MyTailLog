import { loadModelPage } from "@/lib/adCatalogData";
import { serveAdModelCard } from "@/lib/og";
import { ipHashOf, visitorOf } from "@/lib/recordRoom";

// GET /ads/{make}/{model}/og.png: the AD model page's social preview card (GRO-03), the model and how many ADs name
// it. The same resolution as the page: a non-canonical slug or a model no AD names is a 404. Rate limited and drawn
// once per model and count (lib/og.tsx serveAdModelCard).
export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ make: string; model: string }> }) {
  const { make, model } = await params;
  return serveAdModelCard(make, model, {
    visitorKey: ipHashOf(visitorOf(req.headers).ip) ?? "unknown",
    async load(m, mo) {
      const data = await loadModelPage(m, mo);
      return data ? { name: `${data.make.name} ${data.model}`, count: data.ads.exact.length } : null;
    },
  });
}
