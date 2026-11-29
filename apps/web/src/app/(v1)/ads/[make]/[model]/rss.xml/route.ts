import { loadModelPage } from "@/lib/adCatalogData";
import { adModelFeed, mergeFeedAds } from "@/lib/faa/adFeed";

// GET /ads/{make}/{model}/rss.xml: the model page's ADs as an RSS feed (GRO-05). The same resolution as the page: a
// non-canonical slug or a model no AD names is a 404. The catalog read is cached for a day (adCatalogData.ts).
/** The base series an AD names that the model belongs to ("172" for a 172N), as the page heads its series list. */
const seriesName = (models: string[], key: string) => models.filter((m) => key.startsWith(m)).join(" / ") || "base";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ make: string; model: string }> }) {
  const { make, model } = await params;
  const data = await loadModelPage(make, model);
  if (!data) return new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const body = adModelFeed({
    name: `${data.make.name} ${data.model}`,
    pagePath: `/ads/${data.make.slug}/${data.key.toLowerCase()}`,
    // The page's two lists in one stream: ADs naming the model, then those naming its base series, marked as such.
    ads: mergeFeedAds(data.ads.exact, data.ads.series.map((ad) => ({ ...ad, series: seriesName(ad.models, data.key) }))),
  });
  return new Response(body, {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
