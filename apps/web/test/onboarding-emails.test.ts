import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { excludedOnboardingEmail, onboardingMessage } from "../src/lib/onboardingEmails";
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
