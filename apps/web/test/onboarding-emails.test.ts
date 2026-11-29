import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { excludedOnboardingEmail, onboardingMessage, tagLink } from "../src/lib/onboardingEmails";
import type { OnboardingEmailCandidate } from "../src/lib/database.types";

const candidate: OnboardingEmailCandidate = {
  user_id: "11111111-1111-4111-8111-111111111111",
  email: "alex@example.net",
  full_name: "Alex Pilot",
  unsubscribe_token: "22222222-2222-4222-8222-222222222222",
  stage: "logbooks",
  is_catchup: true,
  aircraft_id: "33333333-3333-4333-8333-333333333333",
  tail_number: "N482RL",
};

/** Runs fn with ONBOARDING_EXCLUDE_EMAILS set to value (unset when undefined), then restores it. */
function withExclusions(value: string | undefined, fn: () => void) {
  const saved = process.env.ONBOARDING_EXCLUDE_EMAILS;
  if (value === undefined) delete process.env.ONBOARDING_EXCLUDE_EMAILS;
  else process.env.ONBOARDING_EXCLUDE_EMAILS = value;
  try { fn(); } finally {
    if (saved === undefined) delete process.env.ONBOARDING_EXCLUDE_EMAILS;
    else process.env.ONBOARDING_EXCLUDE_EMAILS = saved;
  }
}

test("generic demo, test and typo addresses never enter onboarding mail", () => {
  withExclusions(undefined, () => {
    for (const email of ["mfb-demo@mytaillog.com", "owner@example.com", "dev@localhost", "e2e@pilots.example.org", "pilot+test@gmail.com", "qa.lead@flying.example.net", "typo@gmial.com", "typo@gmai.com"]) {
      assert.equal(excludedOnboardingEmail(email), true, email);
    }
    assert.equal(excludedOnboardingEmail("warren@example.net"), false);
  });
});

test("ONBOARDING_EXCLUDE_EMAILS excludes listed addresses and @domains, and is empty by default", () => {
  const listed = ["partner.owner@flyingclub.example.net", "someone@private.example.org", "staff@sub.private.example.org"];
  withExclusions(undefined, () => {
    for (const email of listed) assert.equal(excludedOnboardingEmail(email), false, email);
  });
  withExclusions(" Partner.Owner@FlyingClub.example.net , @PRIVATE.example.org,, ", () => {
    for (const email of listed) assert.equal(excludedOnboardingEmail(email), true, email);
    assert.equal(excludedOnboardingEmail("PARTNER.OWNER@flyingclub.example.net "), true);
    assert.equal(excludedOnboardingEmail("other@flyingclub.example.net"), false);
    assert.equal(excludedOnboardingEmail("someone@notprivate.example.org"), false);
  });
  withExclusions("@", () => assert.equal(excludedOnboardingEmail("warren@example.net"), false));
});

test("onboarding exclusions in source are generic, with no personal addresses or private domains", () => {
  const source = readFileSync(new URL("../src/lib/onboardingEmails.ts", import.meta.url), "utf8");
  const allowed = new Set(["mytaillog.com", "example.com", "localhost", "gmai.com", "gmial.com", "gmail.ciom", "iamit.org"]);
  // iamit.org appears only as the published reply-to support address, never as an exclusion.
  const domains = [...source.matchAll(/(?:[a-z0-9._%+-]|["'])@([a-z0-9-]+(?:\.[a-z0-9-]+)+|localhost)/gi)]
    .map((m) => m[1].toLowerCase());
  assert.ok(new Set(domains).has("mytaillog.com"), "the domain scan found nothing; is the regex still right?");
  for (const domain of domains) assert.ok(allowed.has(domain), `unexpected address or domain in source: @${domain}`);
  assert.doesNotMatch(source, /INTERNAL_EMAILS/);
  const internal = source.match(/const INTERNAL_DOMAINS = \[([^\]]*)\]/);
  assert.ok(internal);
  assert.doesNotMatch(internal[1], /iamit/);
});

test("catch-up email has a direct next step, safe text, and both unsubscribe methods", () => {
  const message = onboardingMessage({ ...candidate, tail_number: "N482RL<script>" });
  assert.match(message.subject, /N482RL/);
  assert.match(message.html, /N482RL&lt;script&gt;/);
  assert.doesNotMatch(message.html, /N482RL<script>/);
  assert.match(message.html, /aircraft\/33333333-3333-4333-8333-333333333333\/start/);
  assert.match(message.html, /1321 Upland Dr/);
  assert.match(message.text, /Unsubscribe:/);
  assert.equal(message.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
});

test("every stage points to the matching action", () => {
  const routes = {
    aircraft: "/aircraft/enroll",
    logbooks: "/start",
    extract: "/pages",
    review: "/review",
    success: "/timeline",
  } as const;
  for (const [stage, route] of Object.entries(routes)) {
    const message = onboardingMessage({ ...candidate, stage: stage as OnboardingEmailCandidate["stage"], is_catchup: false });
    assert.ok(message.subject.length > 0, stage);
    assert.ok(message.html.includes(route), stage);
    assert.ok(message.text.includes("Unsubscribe:"), stage);
  }
});

const STAGES: OnboardingEmailCandidate["stage"][] = ["aircraft", "logbooks", "extract", "review", "success", "reminders_off", "annual_handoff"];
const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));

test("GRO-07: every stage renders, and every link in it carries the stage tag", () => {
  for (const stage of STAGES) {
    const message = onboardingMessage({ ...candidate, stage, is_catchup: false });
    const links = hrefs(message.html);
    assert.ok(links.length >= 3, `${stage}: button, unsubscribe and preferences links`);
    for (const href of links) assert.ok(new URL(href).searchParams.get("onb") === stage, `${stage}: untagged link ${href}`);
    // The plain-text part and the one-click header use the same tagged links.
    for (const href of links) assert.ok(message.text.includes(href), `${stage}: ${href} missing from the text part`);
    assert.match(message.headers["List-Unsubscribe"], new RegExp(`onb=${stage}`));
  }
});

test("GRO-07: status ready with reminders off asks for one thing, reminders", () => {
  const message = onboardingMessage({ ...candidate, stage: "reminders_off", is_catchup: false });
  assert.equal(message.subject, "Turn on reminders for N482RL");
  const button = hrefs(message.html)[0];
  assert.equal(button, "https://mytaillog.com/profile?onb=reminders_off#reminders");
  assert.match(message.text, /one email a day at most/);
  assert.equal(message.idempotencyKey, `onboarding-${candidate.user_id}-reminders_off`);
});

test("GRO-07: annual within 60 days points to the IA record room preset for that aircraft", () => {
  const message = onboardingMessage({ ...candidate, stage: "annual_handoff", is_catchup: false });
  assert.match(message.subject, /N482RL's annual is coming up\. Give your IA the records\./);
  assert.equal(hrefs(message.html)[0], "https://mytaillog.com/aircraft/33333333-3333-4333-8333-333333333333/share?audience=ia&onb=annual_handoff");
  assert.match(message.text, /paper logbooks stay the legal record/);
});

test("GRO-07 / G-15: the emails use the D palette, not the old navy and blue", () => {
  for (const stage of STAGES) {
    const { html } = onboardingMessage({ ...candidate, stage, is_catchup: false });
    assert.match(html, /#17191e/, `${stage}: cover masthead`);
    assert.match(html, /#15171b/, `${stage}: ink`);
    for (const old of ["#0b2244", "#1766ad", "#69b4ff", "#edf2f8", "▲"]) assert.ok(!html.includes(old), `${stage}: ${old}`);
  }
});

test("tagLink keeps the fragment last and adds to an existing query", () => {
  assert.equal(tagLink("https://mytaillog.com/profile#reminders", "x"), "https://mytaillog.com/profile?onb=x#reminders");
  assert.equal(tagLink("https://mytaillog.com/a?b=1", "x"), "https://mytaillog.com/a?b=1&onb=x");
});
