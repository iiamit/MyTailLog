import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { excludedOnboardingEmail, onboardingMessage, tagLink, runOnboardingEmails } from "../src/lib/onboardingEmails";
import { sendEmail } from "../src/lib/email";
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


test("saved-page guidance distinguishes failure and allowance without asking for another upload", () => {
  const failed = onboardingMessage({ ...candidate, stage: "extract", reader_status: "failed" });
  assert.match(failed.text, /Reading stopped/);
  assert.match(failed.text, /do not need to upload it again/);
  const waiting = onboardingMessage({ ...candidate, stage: "extract", reader_status: "waiting_allowance" });
  assert.match(waiting.text, /resume automatically/);
  assert.doesNotMatch(waiting.text, /use Read again/);
});

test("a relaunch names the unfinished action and preserves unsubscribe and unique stage", () => {
  for (const next_step of ["aircraft", "logbooks", "extract", "review"] as const) {
    const message = onboardingMessage({ ...candidate, stage: "relaunch", next_step });
    assert.match(message.text, /exactly where you left off/);
    assert.match(message.text, /Unsubscribe:/);
    assert.equal(message.idempotencyKey, `onboarding-${candidate.user_id}-relaunch`);
  }
  assert.throws(() => onboardingMessage({ ...candidate, stage: "relaunch" }), /current next step/);
});

test("progress or opt-out after claiming prevents the send and releases the unused claim", async () => {
  let reads = 0, deleted = 0, sent = 0;
  const savedKey = process.env.RESEND_API_KEY;
  const savedFetch = globalThis.fetch;
  process.env.RESEND_API_KEY = "not-a-real-key";
  globalThis.fetch = async () => { sent++; return new Response("{}", { status: 200 }); };
  const db = {
    rpc: async (_: string, args: { p_ignore_claim?: string }) => {
      reads++;
      if (reads === 1) return { data: [candidate], error: null };
      assert.equal(args.p_ignore_claim, "claim-1");
      return { data: [], error: null };
    },
    from: () => ({
      insert: () => ({ select: () => ({ single: async () => ({ data: { id: "claim-1" }, error: null }) }) }),
      delete: () => ({ eq: async () => { deleted++; return { error: null }; } }),
    }),
  } as unknown as Parameters<typeof runOnboardingEmails>[0];
  try {
    assert.equal(await runOnboardingEmails(db), 0);
    assert.equal(deleted, 1);
    assert.equal(sent, 0);
  } finally {
    globalThis.fetch = savedFetch;
    if (savedKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = savedKey;
  }
});


test("a failed progress recheck releases a claim before any send can start", async () => {
  let reads = 0, deleted = 0;
  const db = {
    rpc: async () => ++reads === 1 ? { data: [candidate], error: null } : { data: null, error: new Error("database unavailable") },
    from: () => ({
      insert: () => ({ select: () => ({ single: async () => ({ data: { id: "claim-1" }, error: null }) }) }),
      delete: () => ({ eq: async () => { deleted++; return { error: null }; } }),
    }),
  } as unknown as Parameters<typeof runOnboardingEmails>[0];
  assert.equal(await runOnboardingEmails(db), 0);
  assert.equal(deleted, 1, "a known preflight failure must not permanently block the user");
});


test("uncertain email outcomes retain onboarding claims; definite rejections and missing keys release them", async () => {
  const previousFetch = globalThis.fetch;
  const previousKey = process.env.RESEND_API_KEY;
  try {
    for (const outcome of ["transport", "server", "rejected", "missing-key"] as const) {
      let claimed = false, requests = 0, deleted = 0;
      if (outcome === "missing-key") delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = "test-only-key";
      globalThis.fetch = async () => {
        requests++;
        if (outcome === "transport") throw new Error("connection ended after sending request");
        return new Response("rejected", { status: outcome === "server" ? 503 : 422 });
      };
      const db = {
        rpc: async (_: string, args: { p_ignore_claim?: string }) => ({ data: claimed && !args.p_ignore_claim ? [] : [candidate], error: null }),
        from: () => ({
          insert: () => ({ select: () => ({ single: async () => { claimed = true; return { data: { id: "claim-1" }, error: null }; } }) }),
          delete: () => ({ eq: async () => { claimed = false; deleted++; return { error: null }; } }),
        }),
      } as unknown as Parameters<typeof runOnboardingEmails>[0];
      assert.equal(await runOnboardingEmails(db), 0, outcome);
      const uncertain = outcome === "transport" || outcome === "server";
      assert.equal(claimed, uncertain, outcome);
      assert.equal(deleted, uncertain ? 0 : 1, outcome);
      if (uncertain) {
        assert.equal(await runOnboardingEmails(db), 0);
        assert.equal(requests, 1, "a later cron must not resend an uncertain message");
      }
      if (outcome === "missing-key") assert.equal(requests, 0);
    }
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previousKey;
  }
});

test("other email callers keep best-effort false on transport and provider failures", async () => {
  const previousFetch = globalThis.fetch;
  const previousKey = process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY = "test-only-key";
  try {
    for (const outcome of ["transport", "server"] as const) {
      globalThis.fetch = async () => {
        if (outcome === "transport") throw new Error("offline");
        return new Response("unavailable", { status: 503 });
      };
      assert.equal(await sendEmail({ to: "pilot@example.net", subject: "Test", html: "test" }), false);
    }
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previousKey;
  }
});
