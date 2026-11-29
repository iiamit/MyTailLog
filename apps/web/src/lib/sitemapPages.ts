import type { MetadataRoute } from "next";
import { GUIDE_SLUGS, GUIDES, guidePath } from "@/lib/guides";

/** The public pages that don't come from the database (the AD model pages are added in sitemap.ts). */
export function staticSitemapPages(base: string): MetadataRoute.Sitemap {
  return [
    { url: `${base}/`, changeFrequency: "weekly", priority: 1 },
    { url: `${base}/demo`, changeFrequency: "monthly", priority: 0.9 },
    { url: `${base}/help`, changeFrequency: "monthly", priority: 0.8 },
    { url: `${base}/faq`, changeFrequency: "monthly", priority: 0.8 },
    { url: `${base}/compare`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${base}/guides`, changeFrequency: "monthly", priority: 0.7 },
    // Every guide, from the same list the pages render (GRO-11).
    ...GUIDE_SLUGS.map((slug) => ({ url: `${base}${guidePath(slug)}`, lastModified: GUIDES[slug].updated, changeFrequency: "monthly" as const, priority: 0.7 })),
    { url: `${base}/switch/myfbo`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${base}/whats-new`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${base}/login`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${base}/ads`, changeFrequency: "weekly", priority: 0.6 },
  ];
}
