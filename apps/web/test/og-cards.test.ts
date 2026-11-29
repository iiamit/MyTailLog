import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GET as defaultCard } from "../src/app/og.png/route";
import { GET as guideCardRoute, generateStaticParams as guideParams } from "../src/app/guides/[slug]/og.png/route";
import { generateMetadata as guidePageMetadata } from "../src/app/guides/[slug]/page";
import { GUIDES, guideBySlug } from "../src/lib/guides";
import { adModelCard, adModelMetadata, DEFAULT_CARD, OgCardView, ogImage } from "../src/lib/og";

// GRO-03: a D-styled default card at /og.png, and per-page cards for AD model pages (model and AD count) and guides,
// with each page's metadata pointing at its own card.

/** The PNG's width and height from its IHDR chunk, after checking the signature. */
async function png(r: Response): Promise<{ width: number; height: number }> {
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "image/png");
  const b = Buffer.from(await r.arrayBuffer());
  assert.deepEqual([...b.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "not a PNG");
  assert.equal(b.subarray(12, 16).toString("ascii"), "IHDR");
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

const params = <T,>(p: T) => ({ params: Promise.resolve(p) });

test("/og.png is drawn from code at 1200×630, and the root layout still points every page at it", async () => {
  assert.deepEqual(await png(defaultCard()), { width: 1200, height: 630 });
  // The old dark glass-cockpit file would shadow the route; it is gone.
  assert.equal(existsSync(new URL("../public/og.png", import.meta.url)), false);
  const layout = readFileSync(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /images: \[\{ url: "\/og\.png", width: 1200, height: 630/);
  // The default card: what MyTailLog is, an example Verdict in the app's grammar, no dates that go stale.
  const html = renderToStaticMarkup(createElement(OgCardView, { card: DEFAULT_CARD }));
  for (const t of ["A searchable index of your paper logbooks", "N734DM", "Nothing tracked is overdue.", "mytaillog.com"]) assert.ok(html.includes(t), t);
  assert.doesNotMatch(html, /\b20\d\d\b/);
});

test("every guide has a card at /guides/{slug}/og.png; an unknown slug is a 404", async () => {
  const slugs = guideParams().map((p) => p.slug);
  assert.deepEqual(slugs, Object.keys(GUIDES));
  for (const slug of slugs) assert.deepEqual(await png(await guideCardRoute(new Request("http://x"), params({ slug }))), { width: 1200, height: 630 });
  for (const slug of ["nope", "constructor", "__proto__"]) {
    assert.equal(guideBySlug(slug), undefined, slug);
    assert.equal((await guideCardRoute(new Request("http://x"), params({ slug }))).status, 404, slug);
  }
});

test("a guide page's metadata points og:image and twitter:image at its own card", async () => {
  const slug = "airworthiness-directive-tracking";
  const m = await guidePageMetadata(params({ slug }));
  const og = m.openGraph as { url: string; siteName: string; images: { url: string; width: number; height: number }[] };
  assert.equal(m.title, GUIDES[slug].title);
  assert.equal(og.url, `https://mytaillog.com/guides/${slug}`);
  assert.equal(og.siteName, "MyTailLog");
  assert.deepEqual(og.images.map((i) => [i.url, i.width, i.height]), [[`/guides/${slug}/og.png`, 1200, 630]]);
  assert.deepEqual((m.twitter as { images: string[]; card: string }).images, [`/guides/${slug}/og.png`]);
  assert.equal((m.twitter as { card: string }).card, "summary_large_image");
  assert.deepEqual(await guidePageMetadata(params({ slug: "nope" })), {});
});

test("an AD model card names the model and its AD count, and the page's metadata points at it", async () => {
  const card = adModelCard("Cessna 172N", 41);
  assert.equal(card.title, "Cessna 172N");
  assert.match(card.line, /^41 ADs name the Cessna 172N in the Federal Register/);
  assert.match(adModelCard("Piper PA-46-500TP", 1).line, /^1 AD names the Piper PA-46-500TP/);
  assert.deepEqual(await png(ogImage(card)), { width: 1200, height: 630 });

  const m = adModelMetadata({ makeSlug: "cessna", modelKey: "172N", name: "Cessna 172N", count: 41 });
  assert.equal(m.title, "Airworthiness directives for the Cessna 172N");
  assert.deepEqual(m.alternates, { canonical: "/ads/cessna/172n" });
  const og = m.openGraph as { url: string; images: { url: string; alt: string }[] };
  assert.equal(og.url, "https://mytaillog.com/ads/cessna/172n");
  assert.deepEqual(og.images.map((i) => i.url), ["/ads/cessna/172n/og.png"]);
  assert.match(og.images[0].alt, /41 ADs/);
  assert.deepEqual((m.twitter as { images: string[] }).images, ["/ads/cessna/172n/og.png"]);
  // The card route lives where the metadata points.
  assert.ok(existsSync(new URL("../src/app/ads/[make]/[model]/og.png/route.tsx", import.meta.url)));
});

test("the preview cards are traced with their fonts for production", () => {
  const cfg = readFileSync(new URL("../next.config.mjs", import.meta.url), "utf8");
  for (const route of ["/og.png", "/ads/[make]/[model]/og.png", "/guides/[slug]/og.png"])
    assert.ok(cfg.includes(`"${route}": ["./src/lib/pdf/fonts/*.ttf"]`), route);
});
