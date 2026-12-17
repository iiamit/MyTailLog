import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateCost } from "../src/lib/extraction/pricing";

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-12, `${a} ≈ ${b}`);

test("estimateCost: current and older Opus generations use their actual rates", () => {
  near(estimateCost("claude-opus-4-8", 1_000_000, 1_000_000), 5 + 25);
  near(estimateCost("claude-opus-4-8", 2_000_000, 0), 10);
  near(estimateCost("claude-opus-5-5", 1_000_000, 1_000_000), 24);
  near(estimateCost("claude-opus-4-1", 1_000_000, 1_000_000), 90);
});

test("estimateCost: Sonnet versions retain their own rates", () => {
  near(estimateCost("claude-sonnet-5", 1_000_000, 1_000_000), 2 + 10);
  near(estimateCost("claude-sonnet-4-6", 1_000_000, 1_000_000), 3 + 15);
});

test("estimateCost: haiku tier at $1/$5 per M", () => {
  near(estimateCost("claude-haiku-4-5", 1_000_000, 1_000_000), 1 + 5);
});

test("estimateCost: matched by substring so dated snapshots still resolve", () => {
  near(estimateCost("claude-haiku-4-5-20251001", 1_000_000, 0), 1);
});

test("estimateCost: an unknown model falls back to the opus tier (never understates cost)", () => {
  near(estimateCost("some-future-model", 1_000_000, 1_000_000), 15 + 75);
});

test("estimateCost: OpenAI Sol, Terra, and Luna tiers", () => {
  near(estimateCost("gpt-5.6-sol", 100_000, 100_000), 3.5);
  near(estimateCost("gpt-5.6-terra", 1_000_000, 1_000_000), 14);
  near(estimateCost("gpt-5.6-luna", 1_000_000, 1_000_000), 1.4);
});

test("estimateCost: zero tokens costs nothing", () => {
  near(estimateCost("claude-opus-4-8", 0, 0), 0);
});

import { usageCost } from "../src/lib/extraction/pricing";

test("OpenAI costs account for cache reads, writes and inclusive output counts", () => {
  // Sum independent calls, not a single aggregate prompt (which would trigger long-context rates).
  const results = [[204794, 72965, 134619], [204795, 72966, 134620]].map(([inputTokens, outputTokens, write]) =>
    usageCost({ provider: "openai", model: "gpt-5.6-sol", inputTokens, outputTokens,
      billing: { cachedInputTokens: 70070, cacheWriteTokens: write, cacheWriteShortTokens: write } }));
  near(results.reduce((sum, r) => sum + r.standardCost, 0), 6.13179375);
  near(results.reduce((sum, r) => sum + r.budgetCost, 0), 6.13179375);
});

test("only explicit provider sponsorship reduces the budget charge to zero", () => {
  const u = { provider: "openai" as const, model: "gpt-6.1-sol", inputTokens: 100000, outputTokens: 100000 };
  near(usageCost(u).budgetCost, 1.2);
  near(usageCost({ ...u, billing: { serviceTier: "incentivized-tier" } }).budgetCost, 1.2);
  near(usageCost({ ...u, billing: { payer: "unknown" } }).budgetCost, 1.2);
  near(usageCost({ ...u, billing: { payer: "openai", serviceTier: "default" } }).budgetCost, 0);
  near(usageCost({ ...u, billing: { payer: "openai" } }).standardCost, 1.2);
});

test("Anthropic cache tokens are additional input, with separate creation TTL rates", () => {
  const cost = usageCost({ provider: "anthropic", model: "claude-opus-5-5", inputTokens: 1000000, outputTokens: 1000000,
    billing: { cachedInputTokens: 1000000, cacheWriteTokens: 3000000, cacheWriteShortTokens: 1000000, cacheWriteLongTokens: 1000000 } });
  near(cost.budgetCost, 4 + 20 + 0.2 + 5 + 8 + 8);
});

test("missing cache details and unknown model overrides remain conservatively priced", () => {
  near(usageCost({ provider: "anthropic", model: "future", inputTokens: 1000000, outputTokens: 1000000 }).budgetCost, 90);
  near(usageCost({ provider: "openai", model: "gpt-6.1-sol", inputTokens: 1000000, outputTokens: 0,
    billing: { cacheWriteTokens: 1000000 } }).budgetCost, 10);
});

test("malformed cache totals cannot undercharge an unsponsored response", () => {
  for (const billing of [{ cachedInputTokens: -1 }, { cachedInputTokens: NaN }, { cachedInputTokens: 1000001 }]) {
    assert.ok(usageCost({ provider: "openai", model: "gpt-6.1-sol", inputTokens: 1000000, outputTokens: 0, billing }).budgetCost >= 2);
  }
});

test("unrecognized future family versions do not inherit old cheaper rates", () => {
  for (const model of ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-6-1"]) {
    near(estimateCost(model, 1000000, 1000000), 90);
  }
});

test("Sol long-context threshold applies to the entire inclusive input and output", () => {
  for (const [model, inputPrice, outputPrice] of [["gpt-6.1-sol", 2, 10], ["gpt-5.6-sol", 5, 30]] as const) {
    near(estimateCost(model, 272000, 1000), (272000 * inputPrice + 1000 * outputPrice) / 1000000);
    near(estimateCost(model, 272001, 1000), (272001 * inputPrice * 2 + 1000 * outputPrice * 1.5) / 1000000);
  }
  // Cache counts are already part of the 272001 total, not added to the threshold again.
  near(usageCost({ provider: "openai", model: "gpt-6.1-sol", inputTokens: 272000, outputTokens: 1000,
    billing: { cachedInputTokens: 100000, cacheWriteTokens: 100000, cacheWriteShortTokens: 50000, cacheWriteLongTokens: 50000 } }).budgetCost,
    (72000 * 2 + 100000 * 0.1 + 50000 * 2.5 + 50000 * 5 + 1000 * 10) / 1000000);
  near(usageCost({ provider: "openai", model: "gpt-6.1-sol", inputTokens: 272001, outputTokens: 1000,
    billing: { cachedInputTokens: 100000, cacheWriteTokens: 100000, cacheWriteShortTokens: 50000, cacheWriteLongTokens: 50000 } }).budgetCost,
    (72001 * 4 + 100000 * 0.2 + 50000 * 5 + 50000 * 10 + 1000 * 15) / 1000000);
});
