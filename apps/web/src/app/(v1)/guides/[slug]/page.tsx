import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MarketingSection, MarketingShell } from "@/components/MarketingShell";
import { GUIDES, guideBySlug } from "@/lib/guides";
import { guideMetadata } from "@/lib/og";

export function generateStaticParams() {
  return Object.keys(GUIDES).map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const guide = guideBySlug(slug);
  return guide ? guideMetadata(slug, guide) : {};
}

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
      </div>
      <MarketingSection id="feature-help" title="Put this into practice">
        <p>Follow the <Link href="/help#identification-pages">identification-page guide</Link>,{" "}
          <Link href="/help#document-inbox">Document inbox guide</Link>,{" "}
          <Link href="/help#engine-history">Engine history guide</Link>{" "}
          or <Link href="/help#annual-packet">annual packet guide</Link>. For spending records, start with the{" "}
          <Link href="/help#expense-csv">expense CSV guide and template</Link>.</p>
      </MarketingSection>
      <MarketingSection id="start" title="Try it on your own books">
        <p>
          A free account opens with the demo aircraft N734DM, so you can look around before adding yours.{" "}
          <Link href="/login?mode=create">Create a free account</Link>. Reading pages with AI has a daily allowance of
          about 50 pages in any 24 hours; add your own Anthropic or OpenAI key to read more.
        </p>
      </MarketingSection>
      <nav aria-label="More owner guides" className="border-t border-rule pt-4">
        <h2 className="text-label text-ink-3">More owner guides</h2>
        <ul className="mt-1 flex flex-wrap gap-x-6">
          {Object.entries(GUIDES).filter(([other]) => other !== slug).map(([other, item]) => (
            <li key={other}>
              <Link href={`/guides/${other}`} className="inline-flex min-h-11 items-center font-semibold text-board-ink underline underline-offset-4">{item.title}</Link>
            </li>
          ))}
        </ul>
      </nav>
    </MarketingShell>
  );
}
