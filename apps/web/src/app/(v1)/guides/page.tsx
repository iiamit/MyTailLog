import type { Metadata } from "next";
import Link from "next/link";
import { MarketingSection, MarketingShell } from "@/components/MarketingShell";
import { GUIDES, GUIDE_GROUPS, GUIDE_SLUGS, guidePath, guideUrl, jsonLdScript } from "@/lib/guides";

const TITLE = "Owner guides";
const DESCRIPTION =
  "Guides for aircraft owners: preparing records for the annual, handing records to a pre-buy mechanic, finding logbook gaps, transponder and pitot-static due dates, and moving your records in.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/guides" },
};

/** GRO-11: the /guides index, grouped by what the owner is doing. */
export default function GuidesIndexPage() {
  const list = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: TITLE,
    description: DESCRIPTION,
    url: "https://mytaillog.com/guides",
    mainEntity: {
      "@type": "ItemList",
      itemListElement: GUIDE_SLUGS.map((slug, i) => ({ "@type": "ListItem", position: i + 1, url: guideUrl(slug), name: GUIDES[slug].title })),
    },
  };

  return (
    <MarketingShell
      group="guides"
      title={TITLE}
      current="/guides"
      lede={
        <p>
          How to keep and hand over an aircraft&apos;s records, written from the regulations and from what MyTailLog actually
          does. The paper logbooks stay the record throughout.
        </p>
      }
      toc={GUIDE_GROUPS.map((g) => ({ id: g.id, title: g.title }))}
    >
      {GUIDE_GROUPS.map((group, gi) => (
        <MarketingSection key={group.id} id={group.id} title={group.title} first={gi === 0}>
          <p>{group.lede}</p>
          <ul className="!list-none !p-0">
            {GUIDE_SLUGS.filter((slug) => GUIDES[slug].group === group.id).map((slug) => (
              <li key={slug} className="!m-0 border-b border-rule py-3 last:border-b-0">
                <Link href={guidePath(slug)} className="inline-flex min-h-11 items-center font-semibold text-board-ink underline underline-offset-4">
                  {GUIDES[slug].title}
                </Link>
                <p className="!mt-0">{GUIDES[slug].description}</p>
              </li>
            ))}
          </ul>
        </MarketingSection>
      ))}
      <MarketingSection id="ads" title="ADs by model">
        <p>
          <Link href="/ads">Airworthiness directives listed by aircraft, engine and propeller model</Link>, from the Federal
          Register. A listing is a lead for your mechanic, not an applicability check.
        </p>
      </MarketingSection>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(list) }} />
    </MarketingShell>
  );
}
