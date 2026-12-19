import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivationFunnel, CapNotice, share } from "../src/app/(v1)/admin/Funnel";

// GRO-04: the admin activation funnel renders the cohort table, the landing column, the room funnel and the
// onboarding stage outcomes from first-party views, and the admin page loads no tracking script.

const props = {
  cohorts: [{ week: "2026-11-23", signed_up: 10, ready_1h: 2, ready_24h: 5, ready_7d: 7, ready_ever: 8, estimated: 0 }],
  landings: [{ landing: "/ads/*", signed_up: 4, ready_24h: 2, ready_ever: 3, last_7d: 1 }],
  rooms: { rooms_created: 12, rooms_created_30d: 5, rooms_viewed: 9, rooms_viewed_30d: 4, room_visitors_30d: 11, room_signups: 3, room_signups_30d: 2, mechanic_link_signups: 1, sample_visitors_30d: 40, sample_signups: 6 },
  stages: [{ stage: "annual_handoff", sent: 4, reached_next: 1, next_milestone: "made a record room within 14 days", last_sent_at: "2026-11-28T10:00:00Z" }],
};

test("share is a count with its percentage of the base", () => {
  assert.equal(share(5, 10), "5 (50%)");
  assert.equal(share(0, 0), "0");
});

test("the cohort table shows 1 h, 24 h and 7 day shares per sign-up week", () => {
  const html = renderToStaticMarkup(createElement(ActivationFunnel, props));
  assert.match(html, /Weekly cohorts: time to Status ready/);
  for (const cell of ["2026-11-23", "2 (20%)", "5 (50%)", "7 (70%)", "8 (80%)"]) assert.ok(html.includes(cell), cell);
  assert.ok(!html.includes("use an estimate"), "no estimate note when nothing is estimated");
  const est = renderToStaticMarkup(createElement(ActivationFunnel, { ...props, cohorts: [{ ...props.cohorts[0], estimated: 3 }] }));
  assert.match(est, /use an estimate/);
});

test("landing pages, record rooms and onboarding stages each get their section", () => {
  const html = renderToStaticMarkup(createElement(ActivationFunnel, props));
  assert.match(html, /Sign-ups by landing page/);
  assert.ok(html.includes("/ads/*") && html.includes("2 (50%)"));
  assert.match(html, /Record rooms/);
  assert.match(html, /Rooms created · 5 in 30 d/);
  assert.match(html, /Room sign-ups · 2 in 30 d/);
  assert.match(html, /Public sample room: 40 visitors in the last 30 days, 6 sign-ups/);
  assert.match(html, /Annual within 60 days/);
  assert.match(html, /1 \(25%\)/);
  assert.match(html, /made a record room within 14 days/);
});

test("empty views render without the optional sections", () => {
  const html = renderToStaticMarkup(createElement(ActivationFunnel, { cohorts: [], landings: [], rooms: null, stages: [] }));
  assert.match(html, /No sign-ups yet/);
  assert.doesNotMatch(html, /Record rooms|landing page|Onboarding emails/);
});

test("first-party only: the admin page and funnel load no script or tracking pixel", () => {
  for (const f of ["../src/app/(v1)/admin/page.tsx", "../src/app/(v1)/admin/Funnel.tsx"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(src, /<script|next\/script|gtag|googletagmanager|plausible|segment\.com|posthog/i, f);
  }
});

test("GRO-13: the admin notice says when today's shared AI budget was reached, and lists recent days", () => {
  const events = [
    { day: "2026-12-03", kind: "shared_daily_usd", first_at: "2026-12-03T15:04:00Z", last_at: "2026-12-03T18:30:00Z", hits: 42, spent_usd: 20.4, ceiling_usd: 20 },
    { day: "2026-12-01", kind: "shared_daily_usd", first_at: "2026-12-01T21:00:00Z", last_at: "2026-12-01T21:10:00Z", hits: 3, spent_usd: 20.1, ceiling_usd: 20 },
    { day: "2026-12-03", kind: "user_daily_calls", first_at: "2026-12-03T10:00:00Z", last_at: "2026-12-03T10:00:00Z", hits: 1, spent_usd: null, ceiling_usd: null },
  ];
  const today = renderToStaticMarkup(createElement(CapNotice, { events, today: "2026-12-03", paused: true }));
  assert.match(today, /role="alert"/);
  assert.match(today, /reached today at 15:04 UTC/);
  assert.match(today, /42 requests refused, last at 18:30 UTC/);
  assert.match(today, /Budget-limit history/);
  assert.match(today, /not daily usage/);
  assert.match(today, /\$20\.40 \/ \$20\.00/);
  assert.ok(!today.includes("10:00 UTC"), "per-user caps are not the shared budget");
  const recovered = renderToStaticMarkup(createElement(CapNotice, { events, today: "2026-12-03", paused: false }));
  assert.doesNotMatch(recovered, /role="alert"|currently paused/);
  assert.match(recovered, /42 requests refused/);
  const calm = renderToStaticMarkup(createElement(CapNotice, { events: [], today: "2026-12-03", paused: false }));
  assert.doesNotMatch(calm, /role="alert"/);
  assert.match(calm, /hasn&#x27;t been reached in the last 14 days/);
  const unavailable = renderToStaticMarkup(createElement(CapNotice, { events: null, today: "2026-12-03", paused: null }));
  assert.match(unavailable, /history is unavailable/);
  assert.doesNotMatch(unavailable, /hasn&#x27;t been reached/);
});
