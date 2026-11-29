import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  aircraftTargets, catalogMake, composeNewAds, isNewAd, newAdGroupsFor, newAdLeads, newAdLine, newAdReceipts, planNewAds,
  type CatalogAd, type NewAdGroup,
} from "../src/lib/newAds";
import { digestHtml, digestSubject } from "../src/lib/reminderEmail";
import { ALERT_DEFAULTS, resolveAlerts } from "../src/lib/reminders";
import { appLinkToWeb } from "../src/ui/NotificationInbox";

// M12.2: an opt-in "a new AD may apply" line inside the existing daily digest and inbox. Matching reuses the
// /ads catalog's make slug and model series; the wording is a lead, never an applicability statement.

const NOW = new Date("2026-11-28T09:00:00Z");
const ad = (o: Partial<CatalogAd>): CatalogAd => ({
  ad_number: "2026-23-04", title: "Airworthiness Directives; Lycoming Engines", effective_date: "2026-12-20",
  makes: ["lycoming"], models: ["O320"], first_seen_at: "2026-11-26T03:00:00Z", ...o,
});
const N734DM = aircraftTargets({ make: "Cessna", model: "172N" }, [
  { component_kind: "engine", make: "Lycoming", model: "O-320-H2AD", is_installed: true },
  { component_kind: "propeller", make: "McCauley", model: "1C160/DTM7557", is_installed: true },
  { component_kind: "engine", make: "Continental", model: "O-200-A", is_installed: false },
]);

test("the line is off by default and the setting merges like the other alert keys", () => {
  assert.equal(ALERT_DEFAULTS.new_ads, false);
  assert.equal(resolveAlerts(null).new_ads, false);
  assert.equal(resolveAlerts({ alerts: { new_ads: true } }).new_ads, true);
  assert.equal(resolveAlerts({ alerts: { new_ads: "yes" as never } }).new_ads, false);
});

test("targets: the airframe and installed engine and propeller, by catalog make", () => {
  assert.deepEqual(N734DM.map((t) => [t.role, t.make, t.model]), [
    ["airframe", "cessna", "172N"], ["engine", "lycoming", "O-320-H2AD"], ["propeller", "mccauley", "1C160/DTM7557"],
  ]);
  assert.deepEqual(catalogMake("Teledyne Continental"), { slug: "continental", name: "Continental" });
  assert.equal(catalogMake("Homebuilt"), null);
  assert.deepEqual(aircraftTargets({ make: null, model: "172N" }), []);
});

test("an AD naming the engine's base series is a lead; others, old rules and tracked ADs are not", () => {
  const ads = [
    ad({}),
    ad({ ad_number: "2026-23-05", makes: ["piper"], models: ["PA28"] }),
    ad({ ad_number: "2026-23-06", makes: ["cessna"], models: ["172N", "172P"], first_seen_at: "2026-11-27T03:00:00Z" }),
    // Re-read from the archive this week, effective in 2009: not news.
    ad({ ad_number: "2009-10-09", effective_date: "2009-06-01", makes: ["cessna"], models: ["172"] }),
    // Stored three weeks ago: outside the window.
    ad({ ad_number: "2026-20-01", first_seen_at: "2026-11-07T03:00:00Z" }),
    // Already on the aircraft's AD list.
    ad({ ad_number: "2026-23-07", makes: ["mccauley"], models: ["1C160"] }),
    // Names a different engine model in the same make.
    ad({ ad_number: "2026-23-08", models: ["IO540"] }),
  ];
  const leads = newAdLeads(ads, N734DM, { now: NOW, tracked: ["AD 2026-23-07"] });
  assert.deepEqual(leads.map((l) => [l.adNumber, l.target.role]), [["2026-23-06", "airframe"], ["2026-23-04", "engine"]]);
  assert.equal(newAdLeads(ads, N734DM, { now: NOW, sentKeys: new Set(["newad:2026-23-06", "newad:2026-23-04"]), tracked: ["2026-23-07"] }).length, 0);
  assert.ok(isNewAd(ad({ effective_date: null }), NOW));
  assert.ok(!isNewAd(ad({ first_seen_at: "2026-11-29T00:00:00Z" }), NOW), "a future timestamp is not trusted");
});

test("the line is a lead to check, never a statement that the AD applies", () => {
  const [lead] = newAdLeads([ad({})], N734DM, { now: NOW });
  const line = newAdLine(lead, "N734DM");
  assert.equal(line, "AD 2026-23-04 names the Lycoming O-320-H2AD (engine). It may apply to N734DM: check it.");
  assert.doesNotMatch(line, /\b(applies|airworthy|compliant|grounded)\b/i);
  const inbox = composeNewAds({ id: "ac-1", tail: "N734DM" }, [lead]);
  assert.equal(inbox.title, "N734DM: a new AD may apply");
  assert.ok(inbox.body.length <= 600);
  assert.match(inbox.body, /applicability is for you and your mechanic to determine/);
  assert.equal(appLinkToWeb(inbox.deepLink), "/aircraft/ac-1/maintenance/ads");
});

const due = [{ aircraftId: "ac-1", title: "N734DM: Annual due Dec 31", lines: ["43 days left. Last done Dec 18, 2025, Airframe p. 52."] }];
const adSection = [{ aircraftId: "ac-1", tail: "N734DM", lines: ["AD 2026-23-04 names the Lycoming O-320-H2AD (engine). It may apply to N734DM: check it."] }];

test("the digest without the line is the reminders digest as before", () => {
  const html = digestHtml(due);
  assert.match(html, /What the records show is coming due/);
  assert.match(html, /N734DM: Annual due Dec 31/);
  assert.doesNotMatch(html, /new-ads|New ADs|may apply/);
  assert.equal(digestSubject(due, [], ["N734DM"]), "MyTailLog: N734DM: Annual due Dec 31");
});

test("the digest with the line adds one section with the lead and the applicability note", () => {
  const html = digestHtml(due, adSection);
  assert.match(html, /What the records show is coming due/);
  assert.match(html, /data-section="new-ads"/);
  assert.match(html, /AD 2026-23-04 names the Lycoming O-320-H2AD \(engine\)\. It may apply to N734DM: check it\./);
  assert.match(html, /href="https:\/\/mytaillog\.com\/aircraft\/ac-1\/maintenance\/ads"/);
  assert.match(html, /not an applicability check/);
  assert.equal(digestSubject(due, adSection, ["N734DM"]), "MyTailLog: reminders for N734DM");
});

test("a day with only the new-AD line still sends one digest, headed for it", () => {
  const html = digestHtml([], adSection);
  assert.doesNotMatch(html, /What the records show is coming due/);
  assert.match(html, /A new AD may apply to your aircraft/);
  assert.equal(digestSubject([], adSection, []), "MyTailLog: a new AD may apply to N734DM");
});

test("digest text is escaped", () => {
  const html = digestHtml([{ aircraftId: "a", title: "<b>x</b>", lines: ["Tom & Jerry"] }]);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(html, /Tom &amp; Jerry/);
});

// --- the daily run's decisions (cron wiring) ---------------------------------------

const groups: NewAdGroup[] = [{ aircraftId: "ac-1", tail: "N734DM", leads: newAdLeads([ad({}), ad({ ad_number: "2026-24-01" })], N734DM, { now: NOW }) }];

test("off means nothing is read and nothing is planned, whatever is pending", async () => {
  let reads = 0;
  const got = await newAdGroupsFor(false, async () => { reads += 1; return groups; });
  assert.deepEqual(got, []);
  assert.equal(reads, 0, "an owner who never turned the line on costs no reads");
  assert.deepEqual(planNewAds({ enabled: false, groups, sent: [], emailOpen: true }), { inbox: [], email: [] });
});

test("a failed new-AD read gives no lines instead of stopping the user's reminders", async () => {
  const errors: unknown[] = [];
  const got = await newAdGroupsFor(true, async () => { throw new Error("component read failed"); }, (e) => errors.push(e));
  assert.deepEqual(got, []);
  assert.equal(errors.length, 1);
  assert.deepEqual(await newAdGroupsFor(true, async () => groups), groups);
});

test("on: each AD goes once per aircraft and channel; a receipt on one channel holds only that channel", () => {
  assert.equal(groups[0].leads.length, 2);
  const fresh = planNewAds({ enabled: true, groups, sent: [], emailOpen: true });
  assert.equal(fresh.inbox[0].leads.length, 2);
  assert.equal(fresh.email[0].leads.length, 2);

  // Yesterday's run put both in the inbox and one in the email.
  const sent = [
    ...newAdReceipts("u-1", "in_app", groups),
    ...newAdReceipts("u-1", "email", [{ ...groups[0], leads: [groups[0].leads[0]] }]),
  ];
  const later = planNewAds({ enabled: true, groups, sent, emailOpen: true });
  assert.deepEqual(later.inbox, [], "the inbox already has both");
  assert.deepEqual(later.email.map((g) => g.leads.map((l) => l.adNumber)), [["2026-24-01"]], "only the AD not yet emailed");

  // A receipt for another aircraft holds nothing here.
  const other = planNewAds({ enabled: true, groups, sent: newAdReceipts("u-1", "in_app", [{ ...groups[0], aircraftId: "ac-2" }]), emailOpen: false });
  assert.equal(other.inbox[0].leads.length, 2);
  assert.deepEqual(other.email, [], "no email when the digest email is closed today");
});

test("receipts are reminder_log rows of kind new_ad keyed by the AD", () => {
  assert.deepEqual(newAdReceipts("u-1", "email", groups)[0], {
    user_id: "u-1", aircraft_id: "ac-1", item_key: "newad:2026-23-04", due_signature: "2026-23-04",
    kind: "new_ad", channel: "email", nth: 1, visit_id: null,
  });
});

test("the daily cron wires the decisions: opt-in gate, best-effort read, plan per channel, ordered catalog read", () => {
  const src = readFileSync(new URL("../src/app/api/cron/daily/route.ts", import.meta.url), "utf8");
  assert.match(src, /newAdGroupsFor\(alerts\.new_ads === true,/);
  assert.match(src, /planNewAds\(\{ enabled: alerts\.new_ads === true, groups: adGroups, sent, emailOpen: open\.includes\("email"\) \}\)/);
  assert.match(src, /newAdReceipts\(userId, "in_app", adInbox\)/);
  assert.match(src, /newAdReceipts\(userId, "email", adMail\)/);
  assert.match(src, /\.order\("first_seen_at", \{ ascending: false \}\)/);
  assert.doesNotMatch(src, /alerts\.new_ads \? await newAdGroups/, "the unguarded read is gone");
});
