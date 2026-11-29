import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import GuidesIndexPage from "../src/app/(v1)/guides/page";
import GuidePage, { generateMetadata as guideMetadataFor } from "../src/app/(v1)/guides/[slug]/page";
import FaqPage from "../src/app/(v1)/faq/page";
import { GUIDES, GUIDE_GROUPS, GUIDE_SLUGS, guideJsonLd, jsonLdScript, type Guide } from "../src/lib/guides";
import { staticSitemapPages } from "../src/lib/sitemapPages";
import { PUBLIC_GROUPS } from "../src/lib/publicNav";
import { checkStrings as checkStringsJs } from "../../../packages/shared/scripts/check-strings.mjs";

const checkStrings = checkStringsJs as unknown as (o: { root: string; files: string[] }) => { violations: unknown[] };

// GRO-11: a /guides index, structured data on every guide, ritual guides, all in the sitemap.
// GRO-09: FAQ punctuation and an API-key answer that covers both providers.

/** The page's own content: the children of its MarketingShell (the shell reads the auth cookie, so it isn't rendered). */
function content(el: ReactNode): string {
  assert.ok(isValidElement(el), "page returns an element");
  return renderToStaticMarkup((el as ReactElement<{ children: ReactNode }>).props.children as ReactElement);
}

/** Every application/ld+json block in the markup, parsed. */
function jsonLd(html: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) out.push(JSON.parse(m[1]));
  return out;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const TODAY = new Date().toISOString().slice(0, 10);

const RITUALS = [
  "annual-inspection-prep",
  "prebuy-records-handoff",
  "finding-logbook-gaps",
  "transponder-pitot-static-checks",
  "moving-from-a-spreadsheet",
  "coming-from-another-app",
];

test("the ritual guides exist, each with sections, a description and dates", () => {
  for (const slug of RITUALS) assert.ok(slug in GUIDES, slug);
  for (const slug of GUIDE_SLUGS) {
    const g: Guide = GUIDES[slug];
    assert.ok(g.sections.length >= 4, `${slug} has steps`);
    assert.ok(g.description.length >= 50 && g.description.length <= 200, `${slug} description length`);
    assert.match(g.published, ISO_DATE);
    assert.match(g.updated, ISO_DATE);
    assert.ok(g.published <= g.updated && g.updated <= TODAY, `${slug} dates`);
  }
});

test("guides carry no release-state wording", () => {
  for (const slug of GUIDE_SLUGS) {
    const text = JSON.stringify(GUIDES[slug]);
    assert.doesNotMatch(text, /new web design|native 2\.0|test builds?|rollout|coming soon|TestFlight/i, slug);
  }
});

test("regulatory guides cite the rules they explain", () => {
  const cites = (slug: string) => (GUIDES[slug as keyof typeof GUIDES] as Guide).references?.map((r) => r.label).join(" ") ?? "";
  assert.match(cites("annual-inspection-prep"), /91\.409/);
  assert.match(cites("transponder-pitot-static-checks"), /91\.413[\s\S]*91\.411[\s\S]*91\.171/);
  assert.match(cites("finding-logbook-gaps"), /91\.417[\s\S]*AC 43-9D/);
  // AC 43-9C was cancelled by AC 43-9D on 2025-09-22: cite the current revision, through the link that follows it.
  for (const slug of GUIDE_SLUGS) {
    assert.doesNotMatch(JSON.stringify(GUIDES[slug]), /43-9C/, slug);
    for (const r of (GUIDES[slug] as Guide).references ?? [])
      if (/AC 43-9/.test(r.label)) assert.match(r.href, /document\.current\/documentNumber\/43-9$/, slug);
  }
  for (const slug of GUIDE_SLUGS)
    for (const r of (GUIDES[slug] as Guide).references ?? []) assert.match(r.href, /^https:\/\/(www\.ecfr\.gov|www\.faa\.gov)\//, `${slug}: ${r.href}`);
});

test("/guides lists every guide under its group, with an ItemList", () => {
  const html = content(GuidesIndexPage());
  for (const g of GUIDE_GROUPS) assert.ok(html.includes(`id="${g.id}"`), g.id);
  for (const slug of GUIDE_SLUGS) assert.ok(html.includes(`href="/guides/${slug}"`), slug);
  const [list] = jsonLd(html);
  assert.equal(list["@type"], "CollectionPage");
  const items = (list.mainEntity as { itemListElement: { url: string; position: number }[] }).itemListElement;
  assert.deepEqual(items.map((i) => i.url), GUIDE_SLUGS.map((s) => `https://mytaillog.com/guides/${s}`));
  assert.deepEqual(items.map((i) => i.position), GUIDE_SLUGS.map((_, i) => i + 1));
});

/** The checks a structured-data validator makes for an Article (and a HowTo's steps). */
function assertValidArticle(slug: string, data: Record<string, unknown>) {
  assert.equal(data["@context"], "https://schema.org");
  const nodes = (data["@graph"] as Record<string, unknown>[] | undefined) ?? [data];
  const article = nodes.find((n) => n["@type"] === "Article");
  assert.ok(article, `${slug} has an Article`);
  const g = GUIDES[slug as keyof typeof GUIDES] as Guide;
  assert.equal(article.headline, g.title);
  assert.ok((article.headline as string).length <= 110, `${slug} headline length`);
  assert.equal(article.url, `https://mytaillog.com/guides/${slug}`);
  assert.equal(article.mainEntityOfPage, article.url);
  assert.equal(article.image, `https://mytaillog.com/guides/${slug}/og.png`);
  assert.match(article.datePublished as string, ISO_DATE);
  assert.match(article.dateModified as string, ISO_DATE);
  for (const who of [article.author, article.publisher] as { "@type": string; name: string }[]) {
    assert.equal(who["@type"], "Organization");
    assert.equal(who.name, "MyTailLog");
  }
  const howTo = nodes.find((n) => n["@type"] === "HowTo");
  assert.equal(Boolean(howTo), g.kind === "HowTo", `${slug} HowTo only when it is one`);
  if (howTo) {
    const steps = howTo.step as { "@type": string; name: string; text: string; position: number; url: string }[];
    assert.equal(steps.length, g.sections.length);
    steps.forEach((s, i) => {
      assert.equal(s["@type"], "HowToStep");
      assert.ok(s.name && s.text, `${slug} step ${i + 1}`);
      assert.equal(s.position, i + 1);
      assert.equal(s.url, `https://mytaillog.com/guides/${slug}#step-${i + 1}`);
    });
  }
}

test("every guide page renders its sections and valid Article / HowTo JSON-LD", async () => {
  for (const slug of GUIDE_SLUGS) {
    const html = content(await GuidePage({ params: Promise.resolve({ slug }) }));
    const g = GUIDES[slug] as Guide;
    g.sections.forEach((_, i) => assert.ok(html.includes(`id="step-${i + 1}"`), `${slug} step anchor ${i + 1}`));
    assert.ok(html.includes(`href="/login?mode=create&amp;ref=guide-${slug}"`), `${slug} sign-up carries the guide`);
    const blocks = jsonLd(html);
    assert.equal(blocks.length, 1, slug);
    assertValidArticle(slug, blocks[0]);
    assert.deepEqual(blocks[0], guideJsonLd(slug, g));
  }
});

test("every guide page has a self-referencing canonical and an article card", async () => {
  for (const slug of GUIDE_SLUGS) {
    const g = GUIDES[slug] as Guide;
    const meta = await guideMetadataFor({ params: Promise.resolve({ slug }) });
    assert.equal(meta.alternates?.canonical, `/guides/${slug}`, slug);
    const og = meta.openGraph as { type?: string; publishedTime?: string; modifiedTime?: string; url?: string };
    assert.equal(og.type, "article", slug);
    assert.equal(og.publishedTime, g.published, slug);
    assert.equal(og.modifiedTime, g.updated, slug);
    assert.equal(og.url, `https://mytaillog.com/guides/${slug}`, slug);
  }
});

test("guide sentences stay readable: none runs to 25 words (12 §1 aims for under 20)", () => {
  const long: string[] = [];
  for (const slug of GUIDE_SLUGS) {
    const g = GUIDES[slug] as Guide;
    for (const text of [g.description, g.lede, ...g.sections.flat()])
      for (const sentence of text.split(/(?<=[.?!])\s+(?=[A-Z0-9"])/))
        if (sentence.split(/\s+/).length >= 25) long.push(`${slug}: ${sentence}`);
  }
  assert.deepEqual(long, []);
});

test("JSON-LD can't close its script element", () => {
  const out = jsonLdScript({ a: "</script><b>" });
  assert.doesNotMatch(out, /</);
  assert.deepEqual(JSON.parse(out), { a: "</script><b>" });
});

test("the sitemap lists /guides and every guide; the nav opens the index", () => {
  const urls = staticSitemapPages("https://mytaillog.com").map((p) => p.url);
  assert.ok(urls.some((url) => url === "https://mytaillog.com/guides"));
  for (const slug of GUIDE_SLUGS) assert.ok(urls.some((url) => url === `https://mytaillog.com/guides/${slug}`), slug);
  assert.equal(new Set(urls).size, urls.length, "no duplicates");
  const guides = PUBLIC_GROUPS.find((g) => g.id === "guides")!;
  assert.equal(guides.pages[0].href, "/guides");
});

test("FAQ: the API-key answer covers Anthropic and OpenAI, in the page and its FAQPage markup", () => {
  const html = content(FaqPage());
  const apiKey = html.slice(html.indexOf('id="api-key"'), html.indexOf('id="supported"'));
  assert.ok(apiKey.includes("sk-ant-") && apiKey.includes("Anthropic Console"), "Anthropic");
  assert.ok(apiKey.includes("<code>sk-</code>") && apiKey.includes("OpenAI platform"), "OpenAI");
  assert.doesNotMatch(apiKey, /It must be a console API key/);
  const faq = jsonLd(html).find((d) => d["@type"] === "FAQPage")!;
  const answer = (faq.mainEntity as { name: string; acceptedAnswer: { text: string } }[]).find((q) => /own AI API key/.test(q.name));
  assert.ok(answer && /Anthropic/.test(answer.acceptedAnswer.text) && /OpenAI/.test(answer.acceptedAnswer.text));
});

test("FAQ: the comma splices are gone", () => {
  const text = content(FaqPage()).split(/<[^>]+>/).join("").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  for (const splice of [
    "is public, that claim",
    "not information, your books",
    "read badly, that replaces",
    "act on it, that's why",
    "import it directly, you don't",
    "do it, either, MyTailLog",
    "one person, there is no company",
    "Next.js server, the README",
    "server role, it isn't",
    "no API access, it won't",
    "duplicates, there's a screen",
    "resolve them, a renter",
    "trains nothing, there is",
  ]) assert.ok(!text.includes(splice), splice);
});

test("banned-word lint passes on the guides, the FAQ and the home page", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const files = [
    "apps/web/src/lib/guides.ts",
    "apps/web/src/app/(v1)/guides/page.tsx",
    "apps/web/src/app/(v1)/guides/[slug]/page.tsx",
    "apps/web/src/app/(v1)/faq/page.tsx",
    "apps/web/src/app/(v1)/page.tsx",
  ].map((f) => root + f);
  const { violations } = checkStrings({ root, files });
  assert.deepEqual(violations, []);
});
