import "server-only";
import { unstable_cache } from "next/cache";
import type { AdCatalog, AdCatalogModel } from "@/lib/database.types";
import { createPublicClient } from "@/lib/supabase/public";
import { displayModel, makeBySlug, normalizeModel, seriesKeys } from "@/lib/faa/adCatalog";
import { countLeads, type LeadTarget } from "@/lib/adLeads";

// The root layout reads the auth cookie, so every page renders dynamically and a
// route-level `revalidate` alone wouldn't cache anything. Cache the catalog reads
// themselves for a day instead (the table only changes weekly). Errors aren't cached.
const DAY = 86400;

/** Upper bound on (make, model) pairs read for the index and sitemap. */
export const MAX_CATALOG_MODELS = 5000;
const PAGE = 1000; // PostgREST's default max rows per request

/** Every (make, model) pair with at least one AD, known makes only, largest first. */
async function fetchCatalogModels(): Promise<AdCatalogModel[]> {
  const supabase = createPublicClient();
  const out: AdCatalogModel[] = [];
  for (let from = 0; from < MAX_CATALOG_MODELS; from += PAGE) {
    const { data, error } = await supabase
      .from("ad_catalog_model")
      .select("make, model, ad_count, latest_effective_date")
      .order("ad_count", { ascending: false })
      .order("make")
      .order("model")
      .range(from, Math.min(from + PAGE, MAX_CATALOG_MODELS) - 1);
    if (error) throw new Error(`ad_catalog_model: ${error.message}`);
    out.push(...(data ?? []));
    if ((data ?? []).length < PAGE) break;
  }
  return out.filter((r) => makeBySlug(r.make));
}

export type ModelAds = { exact: AdCatalog[]; series: AdCatalog[] };

/**
 * ADs filed under `make` that name `model` directly, plus ADs naming a base
 * series it belongs to (an AD on "Model 172" covers a 172N). Newest first.
 */
async function fetchModelAds(make: string, model: string): Promise<ModelAds> {
  const key = normalizeModel(model);
  const { data, error } = await createPublicClient()
    .from("ad_catalog")
    .select("*")
    .contains("makes", [make])
    .overlaps("models", seriesKeys(key))
    .order("effective_date", { ascending: false, nullsFirst: false })
    .limit(1000);
  if (error) throw new Error(`ad_catalog: ${error.message}`);
  const rows = data ?? [];
  return {
    exact: rows.filter((r) => r.models.includes(key)),
    series: rows.filter((r) => !r.models.includes(key)),
  };
}

export const listCatalogModels = unstable_cache(fetchCatalogModels, ["ad-catalog-models"], {
  revalidate: DAY,
});

export const getModelAds = unstable_cache(fetchModelAds, ["ad-catalog-model-ads"], {
  revalidate: DAY,
});

/**
 * An /ads/{make}/{model} route resolved to its make, model key, display name and ADs, or null when the slugs are
 * not canonical or no AD names the model. Shared by the page and its preview card (GRO-03).
 */
export async function loadModelPage(makeSlug: string, modelSlugParam: string) {
  const make = makeBySlug(makeSlug);
  const key = normalizeModel(modelSlugParam);
  if (!make || !key || modelSlugParam !== key.toLowerCase()) return null;
  const ads = await getModelAds(make.slug, key);
  if (ads.exact.length === 0) return null;
  const first = ads.exact[0];
  return { make, key, model: displayModel(key, first.title, first.abstract), ads };
}

/**
 * GRO-05: how many catalog ADs name each lead target (its exact model plus base series), and the distinct total across
 * them. Null when the catalog can't be read, so the leads step stays out of the way rather than showing a wrong 0.
 */
export async function adLeadCounts(targets: LeadTarget[]): Promise<{ total: number; perTarget: { target: LeadTarget; count: number }[] } | null> {
  try {
    const lists = await Promise.all(targets.map(async (t) => {
      const ads = await getModelAds(t.makeSlug, t.key);
      return [...ads.exact, ...ads.series];
    }));
    return { total: countLeads(lists), perTarget: targets.map((target, i) => ({ target, count: lists[i].length })) };
  } catch (e) {
    console.error("ad leads: catalog unavailable", e);
    return null;
  }
}
