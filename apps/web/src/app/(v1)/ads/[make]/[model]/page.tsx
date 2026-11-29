import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { MarketingSection, MarketingShell } from "@/components/MarketingShell";
import type { AdCatalog } from "@/lib/database.types";
import { loadModelPage } from "@/lib/adCatalogData";
import { adModelPath, displayTitle } from "@/lib/faa/adCatalog";
import { adModelFeedPath } from "@/lib/faa/adFeed";
import { adPageTrackHref, relatedMakers } from "@/lib/adLeads";
import { createClient } from "@/lib/supabase/server";
import { adModelMetadata } from "@/lib/og";
import { AdListDisclaimer, TrackCta } from "../../AdCatalogParts";

// The root layout reads the auth cookie. Keep the route dynamic; the catalog
// queries themselves are cached for a day in adCatalogData.ts.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ make: string; model: string }> };

/** Resolve the route to a make + model with ≥1 AD naming it, or null. Deduped per request. */
const load = cache(loadModelPage);

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { make, model } = await params;
  const data = await load(make, model);
  if (!data) return {};
  return adModelMetadata({ makeSlug: data.make.slug, modelKey: data.key, name: `${data.make.name} ${data.model}`, count: data.ads.exact.length });
}

const fmtDate = (d: string | null) =>
  d ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : "date not given";

function AdList({ ads }: { ads: AdCatalog[] }) {
  return (
    <ul className="!m-0 !list-none !p-0">
      {ads.map((ad) => (
        <li key={ad.ad_number} className="!m-0 border-b border-rule py-3 last:border-b-0">
          <p className="flex flex-wrap items-baseline gap-x-3">
            <strong className="tabular-nums">AD {ad.ad_number}</strong>
            <span className="text-small text-ink-3">Effective {fmtDate(ad.effective_date)}</span>
          </p>
          <p className="!mt-1">{displayTitle(ad.title)}</p>
          <p className="!mt-1 flex gap-x-5 text-small">
            {ad.fr_html_url && <a href={ad.fr_html_url} rel="nofollow">Federal Register</a>}
            {ad.pdf_url && <a href={ad.pdf_url} rel="nofollow">Official PDF</a>}
          </p>
        </li>
      ))}
    </ul>
  );
}

export default async function AdModelPage({ params }: Params) {
  const { make, model } = await params;
  const data = await load(make, model);
  if (!data) notFound();
  const name = `${data.make.name} ${data.model}`;
  const series = [...new Set(data.ads.series.flatMap((ad) => ad.models.filter((m) => data.key.startsWith(m))))];
  const pagePath = adModelPath(data.make.slug, data.key);
  const related = relatedMakers(data.make);
  const { data: { user } } = await (await createClient()).auth.getUser();
  const trackHref = adPageTrackHref(data.make.name, data.model, Boolean(user));

  return (
    <MarketingShell
      group="guides"
      title={`Airworthiness directives for the ${name}`}
      lede={`FAA ADs whose titles or abstracts name the ${name}, newest first, from the Federal Register (1994 onward).`}
      current={`/ads/${data.make.slug}/${data.key.toLowerCase()}`}
    >
      <AdListDisclaimer />
      <div className="mt-6">
        <MarketingSection id="named" title={`ADs naming the ${data.model} (${data.ads.exact.length})`} first>
          <AdList ads={data.ads.exact} />
        </MarketingSection>
        {data.ads.series.length > 0 && (
          <MarketingSection id="series" title={`ADs naming the ${series.join(" / ")} series (${data.ads.series.length})`}>
            <p>
              These name a base model the {data.model} belongs to, and may also cover it.
            </p>
            <AdList ads={data.ads.series} />
          </MarketingSection>
        )}
        <p className="border-t border-rule pt-4 text-small text-ink-2">
          Pre-1994 ADs aren&apos;t in the Federal Register archive and aren&apos;t listed here; search
          the{" "}
          <a href="https://drs.faa.gov/" className="font-semibold text-board-ink underline underline-offset-4">
            FAA Dynamic Regulatory System
          </a>{" "}
          for those. <Link href="/ads" className="font-semibold text-board-ink underline underline-offset-4">All makes and models</Link>
        </p>
        {related.length > 0 && (
          <MarketingSection id="engines-props" title="Engines and propellers">
            <p>
              ADs on engines and propellers name their own makers and models, not the airframe. Check the data plates on
              your {data.model}&apos;s engine and propeller, then open their lists:
            </p>
            <ul className="!list-none !p-0 flex flex-wrap gap-x-5">
              {related.map((m) => (
                <li key={m.slug}>
                  <Link href={`/ads#${m.slug}`} className="inline-flex min-h-11 items-center font-semibold text-board-ink underline underline-offset-4">
                    {m.name} {m.kind === "engine" ? "engines" : "propellers"}
                  </Link>
                </li>
              ))}
            </ul>
          </MarketingSection>
        )}
        <MarketingSection id="feed" title="Follow new ADs">
          <p>
            Subscribe to the <a href={adModelFeedPath(pagePath)} type="application/rss+xml">RSS feed for the {name}</a> in
            any feed reader. It lists the ADs that name the {data.model}, newest first, and picks up new ones when the list is
            refreshed from the Federal Register each week. No account needed.
          </p>
        </MarketingSection>
      </div>
      <TrackCta
        href={trackHref}
        note={`Free and open source. Add your ${name} and Find ADs searches for ADs like these, as leads to review with your A&P.`}
      />
    </MarketingShell>
  );
}
