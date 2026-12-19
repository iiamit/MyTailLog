import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AiUsage } from "../src/app/(v1)/admin/AiUsage";

test("daily usage is distinct from rolling budget, includes quiet days and sponsored calls", () => {
  const html = renderToStaticMarkup(createElement(AiUsage, {
    days: [
      { day: "2026-12-19", calls: 2, users: 1, cost_usd: 0, last_call_at: "2026-12-19T04:51:00+00:00" },
      { day: "2026-12-18", calls: 0, users: 0, cost_usd: 0, last_call_at: null },
      { day: "2026-12-17", calls: 317, users: 4, cost_usd: 15.696069, last_call_at: "2026-12-17T23:00:00+00:00" },
    ], rollingSpend: 11.124147, ceiling: 40, launch: false,
  }));
  for (const text of ["Daily shared AI usage", "Rolling 24-hour budget: $11.12 / $40.00", "$15.70", "2026-12-19 04:51 UTC", "not provider invoices", "2026-12-18", ">317<", ">2<"]) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /No shared-key model calls/);
  assert.match(html, /role="region"[^>]+tabindex="0"/);
  assert.match(html, /scope="row"/);
  assert.match(html, /scope="col"/);
});

test("unavailable reports never masquerade as zero usage or zero budget spend", () => {
  const html = renderToStaticMarkup(createElement(AiUsage, { days: null, rollingSpend: null, ceiling: 40, launch: false }));
  assert.match(html, /Usage totals are unavailable/);
  assert.match(html, /budget: unavailable \/ \$40\.00/);
  assert.doesNotMatch(html, /\$0\.00|No shared-key model calls|<table/);
});

test("quiet periods and sub-cent costs remain explicit", () => {
  const empty = renderToStaticMarkup(createElement(AiUsage, {
    days: [{ day: "2026-12-19", calls: 0, users: 0, cost_usd: 0, last_call_at: null }], rollingSpend: 0, ceiling: 0, launch: false,
  }));
  assert.match(empty, /No shared-key model calls recorded/);
  assert.match(empty, /no global limit/);
  const small = renderToStaticMarkup(createElement(AiUsage, {
    days: [{ day: "2026-12-19", calls: 1, users: 1, cost_usd: 0.001, last_call_at: "2026-12-19T01:00:00Z" }], rollingSpend: 0.001, ceiling: 40, launch: true,
  }));
  assert.match(small, /&lt;\$0\.01/);
  assert.match(small, /launch limit in force/);
});
