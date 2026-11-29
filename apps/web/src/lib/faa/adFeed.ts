// GRO-05: an RSS 2.0 feed per AD model page, /ads/{make}/{model}/rss.xml. No account: an owner subscribes in a feed
// reader and sees each new AD that names the model. Items are leads, like the page (C-AD-03).
import { displayTitle } from "./adCatalog";

const SITE = "https://mytaillog.com";

type FeedAd = {
  ad_number: string;
  title: string;
  abstract: string | null;
  effective_date: string | null;
  fr_html_url: string | null;
  first_seen_at?: string | null;
  /** Set on an AD that names a base series of the model (an AD on "Model 172" for a 172N): it may cover the model. */
  series?: string | null;
};

const xml = (value: string) =>
  value.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!)
    // Characters XML 1.0 can't carry at all (control codes from a bad upstream record).
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");

/** RFC 822 date for an ISO date or date-time (RSS 2.0's pubDate), or null. */
export function rfc822(value: string | null | undefined): string | null {
  if (!value) return null;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value);
  return Number.isFinite(t) ? new Date(t).toUTCString() : null;
}

/**
 * When a reader should date the item: the earlier of the day the catalog first stored the AD (close to Federal Register
 * publication) and its effective date. A new AD is published weeks before it takes effect, so the effective date alone
 * would put it in the future; an old AD loaded by the first catalog fill keeps its effective date. Epoch ms, or null.
 */
export function feedTime(ad: Pick<FeedAd, "effective_date" | "first_seen_at">): number | null {
  const times = [ad.first_seen_at, ad.effective_date].map((v) => rfc822(v)).filter((v): v is string => v != null).map((v) => Date.parse(v));
  return times.length ? Math.min(...times) : null;
}

/**
 * The feed's items: ADs naming the model, plus ADs naming a base series it belongs to (marked with that series), once
 * each and newest first. The page lists the two groups apart; a subscriber wants one stream.
 */
export function mergeFeedAds<T extends FeedAd>(exact: T[], series: (T & { series: string })[]): FeedAd[] {
  const seen = new Set<string>();
  const all: FeedAd[] = [];
  for (const ad of [...exact, ...series]) {
    if (seen.has(ad.ad_number)) continue;
    seen.add(ad.ad_number);
    all.push(ad);
  }
  return all.sort((a, b) => (feedTime(b) ?? -Infinity) - (feedTime(a) ?? -Infinity));
}

export const adModelFeedPath = (pagePath: string) => `${pagePath}/rss.xml`;

/** At most this many items: a feed reader only needs the recent ones. */
export const FEED_ITEMS = 50;

/**
 * The feed for one model page. `ads` is newest first (mergeFeedAds). Each item links to the Federal Register text
 * when there is one, else to the model page, and its guid is the AD number, so a reader shows each AD once.
 */
export function adModelFeed(o: { name: string; pagePath: string; ads: FeedAd[]; now?: Date }): string {
  const page = `${SITE}${o.pagePath}`;
  const self = `${SITE}${adModelFeedPath(o.pagePath)}`;
  const ads = o.ads.slice(0, FEED_ITEMS);
  const times = ads.map(feedTime).filter((t): t is number => t != null);
  const newest = times.length ? new Date(Math.max(...times)).toUTCString() : (o.now ?? new Date()).toUTCString();
  const items = ads.map((ad) => {
    const link = ad.fr_html_url ?? page;
    const t = feedTime(ad);
    const date = t == null ? null : new Date(t).toUTCString();
    const why = ad.series
      ? `Listed because the FAA title or abstract names the ${ad.series} series, which may cover the ${o.name}.`
      : `Listed because the FAA title or abstract names the ${o.name}.`;
    const summary = [
      ad.effective_date ? `Effective ${ad.effective_date}.` : null,
      ad.abstract,
      `${why} Whether it applies to a particular aircraft depends on serial numbers, installed equipment and modifications; your mechanic decides.`,
    ].filter(Boolean).join(" ");
    return [
      "<item>",
      `<title>${xml(`AD ${ad.ad_number}: ${displayTitle(ad.title)}`)}</title>`,
      `<link>${xml(link)}</link>`,
      `<guid isPermaLink="false">${xml(`mytaillog-ad-${ad.ad_number}`)}</guid>`,
      date ? `<pubDate>${date}</pubDate>` : "",
      `<description>${xml(summary)}</description>`,
      "</item>",
    ].join("");
  }).join("");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "<channel>",
    `<title>${xml(`Airworthiness directives naming the ${o.name}`)}</title>`,
    `<link>${xml(page)}</link>`,
    `<atom:link href="${xml(self)}" rel="self" type="application/rss+xml"/>`,
    `<description>${xml(`FAA airworthiness directives whose titles or abstracts name the ${o.name}, from the Federal Register, listed by MyTailLog. A listing is a lead, not an applicability check.`)}</description>`,
    "<language>en-us</language>",
    `<lastBuildDate>${newest}</lastBuildDate>`,
    "<ttl>1440</ttl>",
    items,
    "</channel>",
    "</rss>",
  ].join("");
}
