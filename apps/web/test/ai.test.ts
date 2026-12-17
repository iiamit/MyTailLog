import "./helpers/route-harness";
import { FakeSupabase } from "./helpers/fake-supabase";
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateAi } from "../src/lib/extraction/ai";
import { runWithAiContext, type AiUsage } from "../src/lib/extraction/aiContext";

test("generateAi routes OpenAI context and records provider usage", async () => {
  const db = new FakeSupabase();
  db.insert("ai_consent", { user_id: "ai-test", provider: "openai", version: "2026-12-04", revoked_at: null });
  db.install();
  const original = globalThis.fetch;
  let usage: AiUsage | undefined;
  globalThis.fetch = (async (input, init) => String(input).startsWith("https://api.openai.com/") ? new Response(JSON.stringify({
    id: "response-test", billing: { payer: "openai" }, service_tier: "default",
    model: "gpt-6.1-sol",
    output_text: "answer",
    usage: { input_tokens: 4, output_tokens: 2, input_tokens_details: { cached_tokens: 2 } },
  }), { headers: { "Content-Type": "application/json" } }) : original(input, init)) as typeof fetch;
  try {
    const result = await runWithAiContext(
      { userId: "ai-test", provider: "openai", apiKey: "sk-test", onUsage: async (value) => { usage = value; await logAiUsage("ai-test", "extract", value, false); } },
      () => generateAi({
        modelKind: "text",
        systemPrompt: "system",
        content: [{ type: "text", text: "question" }],
        maxOutputTokens: 10,
      }),
    );
    assert.equal(result.text, "answer");
    assert.deepEqual(usage, {
      provider: "openai", model: "gpt-6.1-sol", inputTokens: 4, outputTokens: 2,
      billing: { payer: "openai", serviceTier: "default", responseId: "response-test", cachedInputTokens: 2,
        cacheWriteTokens: undefined, cacheWriteShortTokens: undefined, cacheWriteLongTokens: undefined },
    });
    const row = db.tables.ai_usage[0];
    assert.equal(row.cost_usd, 0);
    assert.equal((row.billing_metadata as Record<string, unknown>).standard_cost_usd, 0.0000242);
    assert.equal((row.billing_metadata as Record<string, unknown>).responseId, "response-test");
  } finally {
    globalThis.fetch = original;
    db.uninstall();
  }
});

import { reasoningParams } from "../src/lib/extraction/anthropic";

test("Opus 5.5 leaves always-on reasoning intact; older models receive supported settings", () => {
  assert.deepEqual(reasoningParams("claude-opus-5-5"), { effort: "medium" });
  assert.deepEqual(reasoningParams("claude-opus-4-8"), { thinking: { type: "adaptive" }, effort: "medium" });
  assert.deepEqual(reasoningParams("claude-opus-4-5-20251101"), {});
  assert.deepEqual(reasoningParams("claude-haiku-4-5"), {});
});

import { logAiUsage, askUsageLogger } from "../src/lib/extraction/aiContext";

test("sponsored calls retain gross cost and call records, and Ask settles the reservation", async () => {
  const db = new FakeSupabase(); db.install();
  const usage: AiUsage = { provider: "openai", model: "gpt-6.1-sol", inputTokens: 1000, outputTokens: 100,
    billing: { payer: "openai", responseId: "resp-billing-test", serviceTier: "default" } };
  try {
    await logAiUsage("ai-test", "extract", usage, false);
    const first = db.tables.ai_usage[0];
    assert.equal(first.cost_usd, 0);
    assert.equal((first.billing_metadata as Record<string, unknown>).standard_cost_usd, 0.003);
    assert.equal((first.billing_metadata as Record<string, unknown>).responseId, "resp-billing-test");
    db.insert("ai_usage", { id: "reserved-ask", user_id: "ai-test", model: "__ask_pending__", cost_usd: 1 });
    const logger = askUsageLogger("reserved-ask", "ai-test", false);
    await logger.log(usage);
    assert.equal(logger.used(), true);
    const settled = db.tables.ai_usage.find((r) => r.id === "reserved-ask")!;
    assert.equal(settled.model, "gpt-6.1-sol");
    assert.equal(settled.cost_usd, 0);
    assert.equal(db.tables.ai_usage.length, 2);
  } finally { db.uninstall(); }
});

test("Anthropic response cache usage reaches the ledger and Opus 5.5 receives supported reasoning", async () => {
  const db = new FakeSupabase(); db.install();
  db.insert("ai_consent", { user_id: "anthropic-test", provider: "anthropic", version: "2026-12-04", revoked_at: null });
  const original = globalThis.fetch;
  let body: Record<string, unknown> | undefined;
  globalThis.fetch = (async (input, init) => {
    if (!String(input).startsWith("https://api.anthropic.com/")) return original(input, init);
    body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ id: "msg-test", type: "message", role: "assistant", model: "claude-opus-5-5",
      content: [{ type: "text", text: "answer" }], stop_reason: "end_turn", usage: {
        input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 200, cache_creation_input_tokens: 300,
        cache_creation: { ephemeral_5m_input_tokens: 250, ephemeral_1h_input_tokens: 50 }, service_tier: "standard",
      } }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await runWithAiContext({ userId: "anthropic-test", provider: "anthropic", apiKey: "sk-test",
      onUsage: (usage) => logAiUsage("anthropic-test", "extract", usage, false) },
      () => generateAi({ modelKind: "handwriting", systemPrompt: "system", content: [{ type: "text", text: "question" }], maxOutputTokens: 100 }));
    assert.equal(body?.model, "claude-opus-5-5");
    assert.equal(body?.thinking, undefined);
    assert.deepEqual(body?.output_config, { effort: "medium" });
    const row = db.tables.ai_usage[0];
    assert.equal(row.input_tokens, 100);
    assert.equal(row.output_tokens, 20);
    assert.equal(row.cost_usd, 0.00249);
    assert.equal((row.billing_metadata as Record<string, unknown>).cachedInputTokens, 200);
    assert.equal((row.billing_metadata as Record<string, unknown>).responseId, "msg-test");
  } finally { globalThis.fetch = original; db.uninstall(); }
});

test("a billed OpenAI empty response is recorded once before the caller receives the error", async () => {
  const db = new FakeSupabase(); db.install();
  db.insert("ai_consent", { user_id: "empty-test", provider: "openai", version: "2026-12-04", revoked_at: null });
  const original = globalThis.fetch;
  globalThis.fetch = (async (input, init) => String(input).startsWith("https://api.openai.com/")
    ? new Response(JSON.stringify({ id: "resp-empty", model: "gpt-6.1-sol", output: [],
      usage: { input_tokens: 1000, output_tokens: 100 } })) : original(input, init)) as typeof fetch;
  try {
    await assert.rejects(runWithAiContext({ userId: "empty-test", provider: "openai", apiKey: "sk-test",
      onUsage: (usage) => logAiUsage("empty-test", "extract", usage, false) },
      () => generateAi({ modelKind: "handwriting", systemPrompt: "system", content: [{ type: "text", text: "question" }], maxOutputTokens: 100 })), /no text output/);
    assert.equal(db.tables.ai_usage.length, 1);
    assert.equal(db.tables.ai_usage[0].cost_usd, 0.003);
    assert.equal((db.tables.ai_usage[0].billing_metadata as Record<string, unknown>).responseId, "resp-empty");
  } finally { globalThis.fetch = original; db.uninstall(); }
});
