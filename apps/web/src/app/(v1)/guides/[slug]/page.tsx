import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MarketingSection, MarketingShell } from "@/components/MarketingShell";
import { GUIDES, guideBySlug, guideJsonLd, guideSignupHref, jsonLdScript } from "@/lib/guides";
import { guideMetadata } from "@/lib/og";

export function generateStaticParams() {
  return Object.keys(GUIDES).map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const guide = guideBySlug(slug);
  return guide ? guideMetadata(slug, guide) : {};
}

const linkClass = "inline-flex min-h-11 items-center font-semibold text-board-ink underline underline-offset-4";

export default async function GuidePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const guide = guideBySlug(slug);
  if (!guide) notFound();

  return (
    <MarketingShell group="guides" title={guide.title} lede={guide.lede} current={`/guides/${slug}`}>
      <div>
        {guide.sections.map(([title, body], index) => (
          <MarketingSection key={title} id={`step-${index + 1}`} title={title} first={index === 0}>
            <p>{body}</p>
          </MarketingSection>
        ))}
        {slug === "airworthiness-directive-tracking" && (
          <MarketingSection id="ad-list" title="A starting list">
            <p>
              <Link href="/ads">Browse airworthiness directives by aircraft, engine and propeller model</Link>.
            </p>
          </MarketingSection>
        )}
        {guide.references && guide.references.length > 0 && (
          <MarketingSection id="sources" title="Sources">
            <ul>
              {guide.references.map((r) => (
                <li key={r.href + r.label}><a href={r.href} rel="noreferrer">{r.label}</a></li>
              ))}
            </ul>
            <p>Rules change. Read the current text, and ask your A&amp;P or IA how it applies to your aircraft.</p>
          </MarketingSection>
        )}
      </div>
      {guide.help && guide.help.length > 0 && (
        <MarketingSection id="feature-help" title="The screens in this guide">
          <ul>
            {guide.help.map((h) => (
              <li key={h.href}><Link href={h.href}>{h.label}</Link></li>
            ))}
          </ul>
        </MarketingSection>
      )}
      <MarketingSection id="start" title="Try it on your own books">
        <p>
          A free account opens with the demo aircraft N734DM, so you can look around before adding yours.{" "}
          <Link href={guideSignupHref(slug)}>Create a free account</Link>. Reading pages with AI has a daily allowance of
          about 50 pages in any 24 hours; add your own Anthropic or OpenAI key to read more.
        </p>
      </MarketingSection>
      <nav aria-label="More owner guides" className="border-t border-rule pt-4">
        <h2 className="text-label text-ink-3">More owner guides</h2>
        <ul className="mt-1 flex flex-wrap gap-x-6">
          <li><Link href="/guides" className={linkClass}>All guides</Link></li>
          {Object.entries(GUIDES).filter(([other]) => other !== slug).map(([other, item]) => (
            <li key={other}>
              <Link href={`/guides/${other}`} className={linkClass}>{item.title}</Link>
            </li>
          ))}
        </ul>
      </nav>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(guideJsonLd(slug, guide)) }} />
    </MarketingShell>
  );
}
