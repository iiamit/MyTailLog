import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { ImageResponse } from "next/og";
import { hit } from "./rateLimit";

// ===========================================================================
// Social preview cards (GRO-03): what Reddit, forums, Facebook groups and messengers show for a link. One D-styled
// card drawn three ways: the site default (/og.png), an AD model page (model and AD count) and a guide. Drawn by
// next/og at request time (or once at build for the default), in the app voice: Libre Franklin on a white leaf over
// the dark cover, the logbook line colours down the leaf's edge. The fonts are the static cuts the PDFs use
// (src/lib/pdf/fonts, traced for these routes in next.config.mjs). No tracking, no third-party fetch.
// ===========================================================================

export const OG_SIZE = { width: 1200, height: 630 } as const;
export const SITE = "https://mytaillog.com";

const C = {
  cover: "#17191e", onCover: "#f2f1ec", onCover2: "#a9adb6",
  leaf: "#ffffff", leaf2: "#f4f4f1", ink: "#15171b", ink2: "#454a52", ink3: "#636973", rule: "#d9dad5", current: "#2f7533",
  lines: ["#23318f", "#a8326b", "#4a4f57", "#0f7fa6", "#6b7078"], // airframe, engine, propeller, avionics, other
};

export type OgCard = {
  /** The small line above the title: what kind of page this is. */
  eyebrow: string;
  title: string;
  line: string;
  /** An example status line on the default card, drawn like the Verdict. */
  example?: { tail: string; verdict: string };
};

let fonts: { name: string; data: Buffer; weight: 400 | 600; style: "normal" }[] | null = null;
function loadFonts() {
  if (!fonts) {
    const dir = path.join(process.cwd(), "src/lib/pdf/fonts");
    fonts = [
      { name: "Franklin", data: readFileSync(path.join(dir, "LibreFranklin-400.ttf")), weight: 400, style: "normal" },
      { name: "Franklin", data: readFileSync(path.join(dir, "LibreFranklin-600.ttf")), weight: 600, style: "normal" },
    ];
  }
  return fonts;
}

/** Long titles step down so two lines always fit the leaf. */
export const titleSize = (title: string) => (title.length <= 28 ? 76 : title.length <= 44 ? 62 : 52);

export function OgCardView({ card }: { card: OgCard }) {
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", background: C.cover, padding: "56px 64px", fontFamily: "Franklin" }}>
      <div style={{ flex: 1, display: "flex", background: C.leaf, borderRadius: 18, overflow: "hidden" }}>
        <div style={{ display: "flex", flexDirection: "column", width: 18 }}>
          {C.lines.map((c) => <div key={c} style={{ flex: 1, background: c }} />)}
        </div>
        <div style={{ flex: 1, display: "flex", flexDirection: "column", padding: "48px 56px 40px 52px" }}>
          <div style={{ display: "flex", fontSize: 26, fontWeight: 600, color: C.ink3 }}>{card.eyebrow}</div>
          <div style={{ display: "flex", marginTop: 18, fontSize: titleSize(card.title), fontWeight: 600, color: C.ink, lineHeight: 1.08, letterSpacing: -1 }}>
            {card.title}
          </div>
          <div style={{ display: "flex", marginTop: 22, fontSize: 30, color: C.ink2, lineHeight: 1.3 }}>{card.line}</div>
          {card.example && (
            <div style={{ display: "flex", alignItems: "center", marginTop: 28, padding: "16px 20px", background: C.leaf2, borderRadius: 10, fontSize: 24, color: C.ink }}>
              <div style={{ display: "flex", width: 14, height: 14, borderRadius: 7, background: C.current, marginRight: 14 }} />
              <div style={{ display: "flex", fontWeight: 600, marginRight: 12 }}>{card.example.tail}</div>
              <div style={{ display: "flex", color: C.ink2 }}>{card.example.verdict}</div>
            </div>
          )}
          <div style={{ display: "flex", marginTop: "auto", paddingTop: 20, borderTop: `2px solid ${C.rule}`, justifyContent: "space-between", fontSize: 24 }}>
            <div style={{ display: "flex", fontWeight: 600, color: C.ink }}>MyTailLog</div>
            <div style={{ display: "flex", color: C.ink3 }}>mytaillog.com</div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The PNG for one card. `cache` is the Cache-Control the route answers with. */
export function ogImage(card: OgCard, cache = "public, max-age=86400, s-maxage=86400"): ImageResponse {
  return new ImageResponse(<OgCardView card={card} />, { ...OG_SIZE, fonts: loadFonts(), headers: { "Cache-Control": cache } });
}

// --- The three cards ------------------------------------------------------------

export const DEFAULT_CARD: OgCard = {
  eyebrow: "Aircraft logbooks",
  title: "A searchable index of your paper logbooks",
  line: "Free and open source. Scan the pages, confirm the entries, see what is due.",
  example: { tail: "N734DM", verdict: "Nothing tracked is overdue. Next: oil change in about 9.7 hours." },
};

export function adModelCard(name: string, count: number): OgCard {
  return {
    eyebrow: "Airworthiness directives",
    title: name,
    line: `${count} ${count === 1 ? "AD names" : "ADs name"} the ${name} in the Federal Register, newest first, with the official text.`,
  };
}

export const guideCard = (g: { title: string; description: string }): OgCard => ({ eyebrow: "Guide", title: g.title, line: g.description });

// --- Serving the AD model card ----------------------------------------------------------

/** Card renders per minute per visitor (hashed IP), the fixed-window limiter the other public routes use. */
export const OG_RATE = 30;
const AD_CARD_CACHE_MAX = 200;
const AD_CARD_CACHE = "public, max-age=86400, s-maxage=86400";
/** Rendered PNGs by make, model and AD count: a new AD changes the count and so the key. Oldest out first. */
const adCards = new Map<string, Uint8Array>();
const textResponse = (status: number, body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...headers } });

export type AdCardDeps = {
  /** The model page's data, as the page resolves it, or null for a non-canonical slug or a model no AD names. */
  load(make: string, model: string): Promise<{ name: string; count: number } | null>;
  /** The hashed IP the rate limit counts. */
  visitorKey: string;
  /** Draws the card (tests count calls). */
  render?: (card: OgCard) => Response;
};

/**
 * GET /ads/{make}/{model}/og.png. Drawing a card costs real CPU (satori and resvg), so each visitor is rate limited
 * and each (model, count) is drawn once per instance; a CDN in front caches it further (s-maxage).
 */
export async function serveAdModelCard(make: string, model: string, deps: AdCardDeps): Promise<Response> {
  const wait = hit(`og:${deps.visitorKey}`, OG_RATE, 60_000);
  if (wait) return textResponse(429, "Too many requests\n", { "Retry-After": String(wait) });
  const data = await deps.load(make, model).catch(() => null);
  if (!data) return textResponse(404, "Not found\n");
  const key = `${make}/${model}/${data.count}`;
  let png = adCards.get(key);
  if (!png) {
    png = new Uint8Array(await (deps.render ?? ((c: OgCard) => ogImage(c)))(adModelCard(data.name, data.count)).arrayBuffer());
    if (adCards.size >= AD_CARD_CACHE_MAX) adCards.delete(adCards.keys().next().value!);
    adCards.set(key, png);
  }
  return new Response(png as BodyInit, { status: 200, headers: { "Content-Type": "image/png", "Cache-Control": AD_CARD_CACHE } });
}

// --- Metadata that points at a card ---------------------------------------------------

export const adModelImagePath = (makeSlug: string, modelKey: string) => `/ads/${makeSlug}/${modelKey.toLowerCase()}/og.png`;
export const guideImagePath = (slug: string) => `/guides/${slug}/og.png`;

/**
 * openGraph and twitter for a page with its own card. A child's openGraph replaces the root layout's whole, so the
 * site name and type are repeated here.
 */
export function previewMetadata(o: { title: string; description: string; path: string; image: string; alt: string }): Pick<Metadata, "openGraph" | "twitter"> {
  const image = { url: o.image, width: OG_SIZE.width, height: OG_SIZE.height, alt: o.alt };
  return {
    openGraph: { type: "website", siteName: "MyTailLog", url: `${SITE}${o.path}`, title: o.title, description: o.description, images: [image] },
    twitter: { card: "summary_large_image", title: o.title, description: o.description, images: [o.image] },
  };
}

/** The AD model page's metadata (title, description, canonical, card). */
export function adModelMetadata(o: { makeSlug: string; modelKey: string; name: string; count: number }): Metadata {
  const title = `Airworthiness directives for the ${o.name}`;
  const description = `${o.count} FAA airworthiness directive${o.count === 1 ? "" : "s"} naming the ${o.name}, newest first, with links to the official Federal Register text.`;
  const canonical = `/ads/${o.makeSlug}/${o.modelKey.toLowerCase()}`;
  return {
    title,
    description,
    // The model's RSS feed (GRO-05), discoverable by feed readers from the page.
    alternates: { canonical, types: { "application/rss+xml": [{ url: `${canonical}/rss.xml`, title: `New ADs naming the ${o.name}` }] } },
    ...previewMetadata({ title, description, path: canonical, image: adModelImagePath(o.makeSlug, o.modelKey), alt: `${title}: ${o.count} AD${o.count === 1 ? "" : "s"}` }),
  };
}

/** A guide's metadata: title, description, a self-referencing canonical (sign-up links add ?ref=), and an article card. */
export function guideMetadata(slug: string, g: { title: string; description: string; published?: string; updated?: string }): Metadata {
  const path = `/guides/${slug}`;
  const card = previewMetadata({ title: g.title, description: g.description, path, image: guideImagePath(slug), alt: g.title });
  return {
    title: g.title,
    description: g.description,
    alternates: { canonical: path },
    ...card,
    openGraph: {
      ...card.openGraph,
      type: "article",
      ...(g.published ? { publishedTime: g.published } : {}),
      ...(g.updated ? { modifiedTime: g.updated } : {}),
    },
  };
}
