import type { MetadataRoute } from "next";
import { listCatalogModels } from "@/lib/adCatalogData";
import { adModelPath } from "@/lib/faa/adCatalog";
import { staticSitemapPages } from "@/lib/sitemapPages";

export const revalidate = 86400;

// Public pages only — everything else is behind auth and disallowed in robots.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = "https://mytaillog.com";
  const pages: MetadataRoute.Sitemap = staticSitemapPages(base);

  // One page per make/model with at least one AD (listCatalogModels caps the
  // count). A database failure must never take the static sitemap down with it.
  try {
    for (const m of await listCatalogModels()) {
      pages.push({
        url: `${base}${adModelPath(m.make, m.model)}`,
        lastModified: m.latest_effective_date ?? undefined,
        changeFrequency: "weekly",
        priority: 0.5,
      });
    }
  } catch (e) {
    console.error("sitemap: AD catalog unavailable", e);
  }
  return pages;
}
