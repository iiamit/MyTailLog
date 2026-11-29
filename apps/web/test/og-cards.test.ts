import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GET as defaultCard } from "../src/app/og.png/route";
import { GET as guideCardRoute, generateStaticParams as guideParams } from "../src/app/(v1)/guides/[slug]/og.png/route";
import { generateMetadata as guidePageMetadata } from "../src/app/(v1)/guides/[slug]/page";
import { GUIDES, guideBySlug } from "../src/lib/guides";
import { adModelCard, adModelMetadata, DEFAULT_CARD, OG_RATE, OgCardView, ogImage, serveAdModelCard, type OgCard } from "../src/lib/og";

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
  // Two root layouts since the route-group split (WEB-01): both point their pages at the card.
  for (const root of ["(v1)", "(v2)"]) {
    const layout = readFileSync(new URL(`../src/app/${root}/layout.tsx`, import.meta.url), "utf8");
    assert.match(layout, /images: \[\{ url: "\/og\.png", width: 1200, height: 630/, `${root}/layout.tsx`);
  }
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
  assert.deepEqual(m.alternates, { canonical: "/ads/cessna/172n", types: { "application/rss+xml": [{ url: "/ads/cessna/172n/rss.xml", title: "New ADs naming the Cessna 172N" }] } });
  const og = m.openGraph as { url: string; images: { url: string; alt: string }[] };
  assert.equal(og.url, "https://mytaillog.com/ads/cessna/172n");
  assert.deepEqual(og.images.map((i) => i.url), ["/ads/cessna/172n/og.png"]);
  assert.match(og.images[0].alt, /41 ADs/);
  const one = adModelMetadata({ makeSlug: "piper", modelKey: "PA-46-500TP", name: "Piper PA-46-500TP", count: 1 }).openGraph as { images: { alt: string }[] };
  assert.equal(one.images[0].alt, "Airworthiness directives for the Piper PA-46-500TP: 1 AD");
  assert.deepEqual((m.twitter as { images: string[] }).images, ["/ads/cessna/172n/og.png"]);
  // The card route lives where the metadata points.
  assert.ok(existsSync(new URL("../src/app/(v1)/ads/[make]/[model]/og.png/route.tsx", import.meta.url)));
});

test("the preview cards are traced with their fonts for production", () => {
  const cfg = readFileSync(new URL("../next.config.mjs", import.meta.url), "utf8");
  for (const route of ["/og.png", "/ads/[make]/[model]/og.png", "/guides/[slug]/og.png"])
    assert.ok(cfg.includes(`"${route}": ["./src/lib/pdf/fonts/*.ttf"]`), route);
});

test("the AD model card route: a 200 PNG from the catalog data, a 404 for a model it doesn't resolve, drawn once per count", async () => {
  const loads: string[] = [];
  let renders = 0;
  const deps = (visitorKey: string) => ({
    visitorKey,
    async load(make: string, model: string) {
      loads.push(`${make}/${model}`);
      return make === "cessna" && model === "172n" ? { name: "Cessna 172N", count: 41 } : null;
    },
    render(card: OgCard) {
      renders += 1;
      assert.equal(card.title, "Cessna 172N");
      return ogImage(card);
    },
  });
  const first = await serveAdModelCard("cessna", "172n", deps("v-1"));
  assert.equal(first.headers.get("cache-control"), "public, max-age=86400, s-maxage=86400");
  assert.deepEqual(await png(first), { width: 1200, height: 630 });
  assert.deepEqual(await png(await serveAdModelCard("cessna", "172n", deps("v-1"))), { width: 1200, height: 630 });
  assert.equal(renders, 1, "the same model and count is drawn once");

  // A non-canonical slug (the page redirects or 404s) is a plain 404 here, and draws nothing.
  const missing = await serveAdModelCard("cessna", "172N-not-a-model", deps("v-1"));
  assert.equal(missing.status, 404);
  assert.equal(renders, 1);
  assert.deepEqual(loads, ["cessna/172n", "cessna/172n", "cessna/172N-not-a-model"]);
  // A failed catalog read is a 404 too, never a 500.
  const broken = await serveAdModelCard("cessna", "172n", { ...deps("v-1"), load: async () => { throw new Error("catalog down"); } });
  assert.equal(broken.status, 404);
});

test("the AD model card route is rate limited per visitor", async () => {
  const deps = { visitorKey: "v-flood", load: async () => null };
  for (let i = 0; i < OG_RATE; i += 1) assert.equal((await serveAdModelCard("x", "y", deps)).status, 404);
  const limited = await serveAdModelCard("x", "y", deps);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) >= 1);
  // Another visitor is unaffected.
  assert.equal((await serveAdModelCard("x", "y", { ...deps, visitorKey: "v-other" })).status, 404);
  // The route wires the page's own resolution and the hashed IP into it.
  const route = readFileSync(new URL("../src/app/(v1)/ads/[make]/[model]/og.png/route.tsx", import.meta.url), "utf8");
  assert.match(route, /serveAdModelCard\(make, model, \{/);
  assert.match(route, /loadModelPage\(m, mo\)/);
  assert.match(route, /ipHashOf\(visitorOf\(req\.headers\)\.ip\)/);
});
