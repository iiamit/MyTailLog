import { loadModelPage } from "@/lib/adCatalogData";
import { adModelFeed } from "@/lib/faa/adFeed";

// GET /ads/{make}/{model}/rss.xml: the model page's ADs as an RSS feed (GRO-05). The same resolution as the page: a
// non-canonical slug or a model no AD names is a 404. The catalog read is cached for a day (adCatalogData.ts).
export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ make: string; model: string }> }) {
  const { make, model } = await params;
  const data = await loadModelPage(make, model);
  if (!data) return new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const body = adModelFeed({
    name: `${data.make.name} ${data.model}`,
    pagePath: `/ads/${data.make.slug}/${data.key.toLowerCase()}`,
    ads: data.ads.exact,
  });
  return new Response(body, {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
