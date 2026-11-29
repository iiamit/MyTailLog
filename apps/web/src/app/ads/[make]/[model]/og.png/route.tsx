import { loadModelPage } from "@/lib/adCatalogData";
import { adModelCard, ogImage } from "@/lib/og";

// GET /ads/{make}/{model}/og.png: the AD model page's social preview card (GRO-03), the model and how many ADs name
// it. The same resolution as the page: a non-canonical slug or a model no AD names is a 404.
export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ make: string; model: string }> }) {
  const { make, model } = await params;
  const data = await loadModelPage(make, model).catch(() => null);
  if (!data) return new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  return ogImage(adModelCard(`${data.make.name} ${data.model}`, data.ads.exact.length));
}
