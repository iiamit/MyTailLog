import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { addAircraftHref, adLeadTargets, adPageTrackHref, aircraftPrefill, catalogMakeFor, countLeads, leadsMissing, leadsSentence, relatedMakers } from "../src/lib/adLeads";
import { FEED_ITEMS, adModelFeed, adModelFeedPath, feedTime, mergeFeedAds, rfc822 } from "../src/lib/faa/adFeed";
import { makeBySlug } from "../src/lib/faa/adCatalog";
import { adModelMetadata } from "../src/lib/og";
import { v1ToV2, v2ToV1 } from "../src/lib/uiV2";
import { AdLeadsView } from "../src/ui/AdLeadsView";

// GRO-05: AD pages carry make and model into Add an aircraft, link the engine and propeller makers, offer a per-model
// RSS feed, and setup / annual prep count the ADs that name the airframe, engine and propeller, worded as leads.
// (fast-xml-parser arrives with @google-cloud/storage; it stands in for a feed validator here.)

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("the AD page's link carries the make and model through sign-up into Add an aircraft", () => {
  const out = adPageTrackHref("Cessna", "172N", false);
  // The same URL the e2e spec follows.
  assert.equal(out, "/login?mode=create&ref=ad-page&next=%2Faircraft%2Fnew%3Fmake%3DCessna%26model%3D172N");
  const login = new URL(out, "https://mytaillog.com");
  assert.equal(login.pathname, "/login");
  assert.equal(login.searchParams.get("mode"), "create");
  assert.equal(login.searchParams.get("ref"), "ad-page");
  const next = new URL(login.searchParams.get("next")!, "https://mytaillog.com");
  assert.equal(next.pathname, "/aircraft/new");
  assert.deepEqual(aircraftPrefill(Object.fromEntries(next.searchParams)), { make: "Cessna", model: "172N" });
  // Signed in, straight to the form.
  assert.equal(adPageTrackHref("Piper", "PA-28-181", true), "/aircraft/new?make=Piper&model=PA-28-181");
  assert.equal(addAircraftHref("Piper", "PA-28-181"), "/aircraft/new?make=Piper&model=PA-28-181");
});

test("the prefill takes short plain make and model text only", () => {
  assert.deepEqual(aircraftPrefill({ make: " Beechcraft ", model: "A36" }), { make: "Beechcraft", model: "A36" });
  assert.deepEqual(aircraftPrefill({ make: ["Mooney", "x"], model: ["M20J"] }), { make: "Mooney", model: "M20J" });
  for (const bad of [{}, { make: "Cessna" }, { make: "<b>", model: "172N" }, { make: "Cessna", model: "x".repeat(41) }, { make: "Cessna", model: "172N\"><script>" }, { make: "", model: "" }])
    assert.equal(aircraftPrefill(bad), null, JSON.stringify(bad));
});

test("the make and model survive the move between designs", () => {
  const q = new URLSearchParams({ make: "Cessna", model: "172N" });
  assert.equal(v1ToV2("/aircraft/enroll", q), "/aircraft/new?make=Cessna&model=172N");
  assert.equal(v2ToV1("/aircraft/new", q), "/aircraft/enroll?make=Cessna&model=172N");
  assert.equal(v1ToV2("/aircraft/enroll", new URLSearchParams()), "/aircraft/new");
  assert.equal(v2ToV1("/aircraft/new", new URLSearchParams()), "/aircraft/enroll");
});

test("both add forms fill Make and Model from the prefill", () => {
  const v2 = read("../src/app/(v2)/v2/aircraft/new/AddAircraftForm.tsx");
  assert.match(v2, /reg\("make", "Make", \{ defaultValue: prefill\?\.make \}\)/);
  assert.match(v2, /reg\("model", "Model", \{ defaultValue: prefill\?\.model \}\)/);
  assert.match(read("../src/app/(v2)/v2/aircraft/new/page.tsx"), /aircraftPrefill\(await searchParams\)/);
  const v1 = read("../src/app/(v1)/aircraft/enroll/EnrollForm.tsx");
  assert.match(v1, /name="make" placeholder="Cessna" defaultValue=\{prefill\?\.make\}/);
  assert.match(v1, /name="model" placeholder="172N" defaultValue=\{prefill\?\.model\}/);
});

test("an airframe's AD page links the engine and propeller makers; the page offers its feed", () => {
  assert.deepEqual(relatedMakers(makeBySlug("cessna")!).map((m) => m.slug), ["lycoming", "continental", "hartzell", "mccauley"]);
  assert.deepEqual(relatedMakers(makeBySlug("lycoming")!), []);
  const page = read("../src/app/(v1)/ads/[make]/[model]/page.tsx");
  assert.match(page, /adPageTrackHref\(data\.make\.name, data\.model, Boolean\(user\)\)/);
  assert.match(page, /href=\{`\/ads#\$\{m\.slug\}`\}/);
  assert.match(page, /href=\{adModelFeedPath\(pagePath\)\}/);
  const meta = adModelMetadata({ makeSlug: "cessna", modelKey: "172N", name: "Cessna 172N", count: 3 });
  assert.deepEqual(meta.alternates?.types, { "application/rss+xml": [{ url: "/ads/cessna/172n/rss.xml", title: "New ADs naming the Cessna 172N" }] });
});

test("catalog makes from registry and equipment text", () => {
  assert.equal(catalogMakeFor("CESSNA")?.slug, "cessna");
  assert.equal(catalogMakeFor("TEXTRON LYCOMING")?.slug, "lycoming");
  assert.equal(catalogMakeFor("Continental")?.slug, "continental");
  assert.equal(catalogMakeFor("MOONEY AIRPLANE CO INC")?.slug, "mooney");
  assert.equal(catalogMakeFor("TEXTRON AVIATION INC"), undefined, "not guessed between Cessna and Beechcraft");
  assert.equal(catalogMakeFor("Garmin"), undefined);
  assert.equal(catalogMakeFor("Cirrus")?.slug, "cirrus");
  assert.equal(catalogMakeFor("notcontinental"), undefined, "a slug must be a whole word");
  assert.equal(catalogMakeFor(null), undefined);
});

test("lead targets: the airframe and each installed engine and propeller the catalog lists", () => {
  const targets = adLeadTargets({ make: "CESSNA", model: "172N" }, [
    { component_kind: "engine", make: "Lycoming", model: "O-320-H2AD", is_installed: true },
    { component_kind: "engine", make: "Lycoming", model: "O-320-H2AD", is_installed: true }, // listed twice
    { component_kind: "engine", make: "Continental", model: "O-300-D", is_installed: false }, // removed
    { component_kind: "propeller", make: "McCauley", model: "1C160/DTM7553", is_installed: true },
    { component_kind: "propeller", make: "Lycoming", model: "X1", is_installed: true }, // a maker that builds no propellers
    { component_kind: "equipment", make: "Garmin", model: "GTX 345", is_installed: true },
    { component_kind: "engine", make: "Lycoming", model: null, is_installed: true },
  ]);
  assert.deepEqual(targets.map((t) => [t.role, t.makeSlug, t.key, t.label, t.href]), [
    ["airframe", "cessna", "172N", "Cessna 172N", "/ads/cessna/172n"],
    ["engine", "lycoming", "O320H2AD", "Lycoming O-320-H2AD", "/ads/lycoming/o320h2ad"],
    ["propeller", "mccauley", "1C160DTM7553", "McCauley 1C160/DTM7553", "/ads/mccauley/1c160dtm7553"],
  ]);
  assert.deepEqual(adLeadTargets({ make: null, model: null }, []), []);
});

test("candidates are distinct ADs, and the wording is a lead", () => {
  assert.equal(countLeads([[{ ad_number: "2011-10-09" }, { ad_number: "2001-23-03" }], [{ ad_number: "2011-10-09" }], []]), 2);
  assert.equal(leadsSentence(12), "ADs that name your airframe, engine and propeller: 12 candidates.");
  assert.equal(leadsSentence(1), "ADs that name your airframe, engine and propeller: 1 candidate.");
  const html = renderToStaticMarkup(createElement(AdLeadsView, {
    counts: { total: 5, perTarget: adLeadTargets({ make: "Cessna", model: "172N" }, [{ component_kind: "engine", make: "Lycoming", model: "O-320-H2AD" }]).map((target, i) => ({ target, count: [4, 1][i] })) },
    findHref: "/aircraft/a1/maintenance/ads/find",
  }));
  assert.ok(html.includes("ADs that name your airframe and engine: 5 candidates."), "names only what it counted");
  assert.ok(html.includes("Add the propeller under Equipment, with make and model, to include its ADs."));
  assert.ok(html.includes("Review them with your A&amp;P."));
  assert.ok(html.includes('href="/ads/cessna/172n"') && html.includes("4 ADs name it"));
  assert.ok(html.includes('href="/ads/lycoming/o320h2ad"') && html.includes("1 AD names it"));
  assert.ok(html.includes('href="/aircraft/a1/maintenance/ads/find"'));
  assert.doesNotMatch(html, /applies to your aircraft|apply to your aircraft|compliant/i);
  const viewer = renderToStaticMarkup(createElement(AdLeadsView, { counts: { total: 0, perTarget: [] }, findHref: null }));
  assert.doesNotMatch(viewer, /Find ADs/, "a viewer has no Find ADs button");
  for (const p of ["../src/app/(v2)/v2/aircraft/[id]/setup/page.tsx", "../src/app/(v2)/v2/aircraft/[id]/maintenance/annual/page.tsx"])
    assert.match(read(p), /<AdLeads aircraftId=\{id\} canEdit=\{context\.canEdit\} \/>/, p);
});

const AD = (n: number, over: Record<string, unknown> = {}) => ({
  ad_number: `2020-0${n}-0${n}`,
  title: `Airworthiness Directives; Textron Aviation Inc. Airplanes & <parts> ${n}`,
  abstract: "The FAA is adopting a new AD for certain Model 172N airplanes.\u0007",
  effective_date: `2020-0${n}-1${n}`,
  fr_html_url: `https://www.federalregister.gov/documents/2020/0${n}/0${n}/x`,
  ...over,
});

test("the per-model RSS feed is well-formed RSS 2.0 a reader can parse", () => {
  const body = adModelFeed({ name: "Cessna 172N", pagePath: "/ads/cessna/172n", ads: [AD(3), AD(2), AD(1, { fr_html_url: null, effective_date: null })], now: new Date("2026-11-29T12:00:00Z") });
  assert.equal(XMLValidator.validate(body), true);
  const doc = new XMLParser({ ignoreAttributes: false, isArray: (name) => name === "item" }).parse(body);
  assert.equal(doc.rss["@_version"], "2.0");
  const ch = doc.rss.channel;
  assert.equal(ch.title, "Airworthiness directives naming the Cessna 172N");
  assert.equal(ch.link, "https://mytaillog.com/ads/cessna/172n");
  assert.ok(ch.description.length > 0);
  assert.equal(ch["atom:link"]["@_href"], `https://mytaillog.com${adModelFeedPath("/ads/cessna/172n")}`);
  assert.equal(ch["atom:link"]["@_rel"], "self");
  assert.match(ch.lastBuildDate, /^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/);
  const items = ch.item as Record<string, unknown>[];
  assert.equal(items.length, 3);
  const first = items[0] as { title: string; link: string; guid: { "#text": string; "@_isPermaLink": string }; pubDate: string; description: string };
  assert.equal(first.title, "AD 2020-03-03: Textron Aviation Inc. Airplanes & <parts> 3", "escaped in the XML, intact once parsed");
  assert.match(body, /Airplanes &amp; &lt;parts&gt; 3/);
  assert.equal(first.link, "https://www.federalregister.gov/documents/2020/03/03/x");
  assert.equal(first.guid["#text"], "mytaillog-ad-2020-03-03");
  assert.equal(first.guid["@_isPermaLink"], "false");
  assert.equal(first.pubDate, "Fri, 13 Mar 2020 00:00:00 GMT");
  assert.match(first.description, /your mechanic decides/);
  assert.doesNotMatch(body, /\u0007/, "control characters are dropped");
  const last = items[2] as { link: string; pubDate?: string };
  assert.equal(last.link, "https://mytaillog.com/ads/cessna/172n", "no Federal Register link: the model page");
  assert.equal(last.pubDate, undefined);
  assert.equal(new Set(items.map((i) => (i.guid as { "#text": string })["#text"])).size, 3, "guids are unique");
});

test("the feed keeps the newest items only, and dates read as RFC 822", () => {
  const many = Array.from({ length: FEED_ITEMS + 10 }, (_, i) => ({ ...AD(1), ad_number: `2020-01-${String(i).padStart(2, "0")}` }));
  const body = adModelFeed({ name: "Cessna 172N", pagePath: "/ads/cessna/172n", ads: many });
  assert.equal(XMLValidator.validate(body), true);
  assert.equal((body.match(/<item>/g) ?? []).length, FEED_ITEMS);
  assert.equal(rfc822("2024-02-29"), "Thu, 29 Feb 2024 00:00:00 GMT");
  assert.equal(rfc822("not a date"), null);
  assert.equal(rfc822(null), null);
  const empty = adModelFeed({ name: "Cessna 172N", pagePath: "/ads/cessna/172n", ads: [], now: new Date("2026-11-29T00:00:00Z") });
  assert.equal(XMLValidator.validate(empty), true);
  assert.match(empty, /<lastBuildDate>Sun, 29 Nov 2026 00:00:00 GMT<\/lastBuildDate>/);
});

test("the feed merges series ADs with the model's, once each, newest first, and marks them", () => {
  const exact = [AD(3, { first_seen_at: "2020-03-01T00:00:00Z" }), AD(1, { first_seen_at: "2020-01-01T00:00:00Z" })];
  const series = [
    { ...AD(2, { first_seen_at: "2020-02-01T00:00:00Z" }), series: "172" },
    { ...AD(3), series: "172" }, // also names the model: listed once, as the model's
  ];
  const merged = mergeFeedAds(exact, series);
  assert.deepEqual(merged.map((a) => a.ad_number), ["2020-03-03", "2020-02-02", "2020-01-01"]);
  const body = adModelFeed({ name: "Cessna 172N", pagePath: "/ads/cessna/172n", ads: merged });
  assert.equal(XMLValidator.validate(body), true);
  const items = new XMLParser({ isArray: (n) => n === "item" }).parse(body).rss.channel.item as { description: string }[];
  assert.match(items[1].description, /names the 172 series, which may cover the Cessna 172N\./);
  assert.doesNotMatch(items[0].description, /series/);
  assert.match(read("../src/app/(v1)/ads/[make]/[model]/rss.xml/route.ts"), /mergeFeedAds\(data\.ads\.exact, data\.ads\.series/);
});

test("a newly published AD is dated when the catalog first saw it, not on its future effective date", () => {
  const fresh = AD(1, { effective_date: "2026-12-30", first_seen_at: "2026-11-25T06:00:00Z" });
  const old = AD(2, { effective_date: "2001-05-10", first_seen_at: "2025-06-01T00:00:00Z" }); // loaded by the first fill
  assert.equal(new Date(feedTime(fresh)!).toISOString(), "2026-11-25T06:00:00.000Z");
  assert.equal(new Date(feedTime(old)!).toISOString(), "2001-05-10T00:00:00.000Z");
  assert.equal(feedTime(AD(3, { effective_date: null, first_seen_at: null })), null);
  const body = adModelFeed({ name: "Cessna 172N", pagePath: "/ads/cessna/172n", ads: mergeFeedAds([old, fresh], []) });
  const ch = new XMLParser({ isArray: (n) => n === "item" }).parse(body).rss.channel;
  assert.equal(ch.item[0].pubDate, "Wed, 25 Nov 2026 06:00:00 GMT");
  assert.match(ch.item[0].description, /^Effective 2026-12-30\./, "the effective date stays in the text");
  assert.equal(ch.lastBuildDate, "Wed, 25 Nov 2026 06:00:00 GMT");
});

test("the leads line names only the parts it counted, and says what to add for the rest", () => {
  assert.equal(leadsSentence(14, ["airframe"]), "ADs that name your airframe: 14 candidates.");
  assert.equal(leadsSentence(3, ["propeller", "airframe"]), "ADs that name your airframe and propeller: 3 candidates.");
  assert.equal(leadsSentence(9, ["airframe", "engine", "propeller"]), "ADs that name your airframe, engine and propeller: 9 candidates.");
  assert.equal(leadsMissing(["airframe"]), "Add the engine and propeller under Equipment, with make and model, to include their ADs.");
  assert.equal(leadsMissing(["airframe", "engine"]), "Add the propeller under Equipment, with make and model, to include its ADs.");
  assert.equal(leadsMissing(["airframe", "engine", "propeller"]), null);
  // Right after Add aircraft: only the airframe is on record.
  const counts = { total: 14, perTarget: adLeadTargets({ make: "Cessna", model: "172N" }, []).map((target) => ({ target, count: 14 })) };
  const owner = renderToStaticMarkup(createElement(AdLeadsView, { counts, findHref: "/aircraft/a1/maintenance/ads/find", equipmentHref: "/aircraft/a1/equipment" }));
  assert.ok(owner.includes("ADs that name your airframe: 14 candidates."));
  assert.doesNotMatch(owner, /engine and propeller: 14/);
  assert.ok(owner.includes('href="/aircraft/a1/equipment"'));
  const full = { total: 6, perTarget: adLeadTargets({ make: "Cessna", model: "172N" }, [
    { component_kind: "engine", make: "Lycoming", model: "O-320-H2AD" },
    { component_kind: "propeller", make: "McCauley", model: "1C160" },
  ]).map((target) => ({ target, count: 2 })) };
  assert.equal(full.perTarget.length, 3, "the fixture covers all three roles");
  const done = renderToStaticMarkup(createElement(AdLeadsView, { counts: full, findHref: null }));
  assert.ok(done.includes("ADs that name your airframe, engine and propeller: 6 candidates."));
  assert.doesNotMatch(done, /under Equipment/);
});
