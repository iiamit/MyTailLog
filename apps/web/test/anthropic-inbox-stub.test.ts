import { test } from "node:test";
import assert from "node:assert/strict";
import { getAnthropic } from "../src/lib/extraction/anthropic";
import { runWithAiContext } from "../src/lib/extraction/aiContext";

test("the inbox oil classifier stub recognizes only the explicit synthetic PDF and schema", async () => {
  const previous = process.env.E2E_STUB_AI;
  process.env.E2E_STUB_AI = "1";
  try {
    const client = getAnthropic();
    for (const [pdf, classifier, expected] of [
      ["%PDF-1.4\n% MyTailLog E2E oil report", true, "oil_report"],
      ["%PDF-1.4\nordinary blank fixture", true, undefined],
      ["%PDF-1.4\n% MyTailLog E2E oil report", false, undefined],
    ] as const) {
      const response = await runWithAiContext({ userId: "e2e-stub", provider: "anthropic", apiKey: "e2e-stub" }, () => client.messages.create({
        model: "e2e-stub", max_tokens: 100,
        messages: [{ role: "user", content: [{ type: "document", source: { type: "base64", media_type: "application/pdf", data: Buffer.from(pdf).toString("base64") } }] }],
        output_config: { format: { type: "json_schema", schema: { type: "object", properties: classifier ? { kind: { type: "string" }, vendor: { type: "string" } } : {} } } },
      }));
      const block = response.content.find((part) => part.type === "text");
      assert.ok(block && block.type === "text");
      const result = JSON.parse(block.text);
      assert.equal(result.kind, expected);
      if (!expected) assert.equal(result.answer, "E2E stubbed answer.");
    }
  } finally {
    if (previous === undefined) delete process.env.E2E_STUB_AI;
    else process.env.E2E_STUB_AI = previous;
  }
});
