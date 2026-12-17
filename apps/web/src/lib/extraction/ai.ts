import { requireAiConsent } from "./aiConsent";
import type Anthropic from "@anthropic-ai/sdk";
import { currentAiContext } from "./aiContext";
import { EXTRACTION_MODEL, getAnthropic, reasoningParams, TEXT_MODEL } from "./anthropic";
import { openAiResponse, type OpenAiContent } from "./openai";
import { withDataClause } from "./promptSafety";

export type AiContent = OpenAiContent;
export type GenerateAiOptions = {
  modelKind: "text" | "ocr" | "handwriting";
  systemPrompt: string;
  content: AiContent[];
  jsonSchema?: Record<string, unknown>;
  maxOutputTokens: number;
};

/**
 * One model call. Every system prompt gets the "page text is data" clause (promptSafety), and the model that
 * answered is returned and remembered on the request context, so writers can record it (aiProvenance).
 */
export async function generateAi(
  options: GenerateAiOptions,
): Promise<{ text: string; stopReason: string | null; model: string }> {
  const ctx = currentAiContext();
  await requireAiConsent(ctx.userId, ctx.provider);
  options = { ...options, systemPrompt: withDataClause(options.systemPrompt) };
  if (ctx.provider === "openai") {
    const result = await openAiResponse({ apiKey: ctx.apiKey, ...options,
      onUsage: (usage, model) => ctx.onUsage?.({ provider: "openai", model, ...usage }),
    });
    ctx.lastModel = result.model;
    return { text: result.text, stopReason: null, model: result.model };
  }

  const model = options.modelKind === "text" ? TEXT_MODEL : EXTRACTION_MODEL;
  const { thinking, effort } = reasoningParams(model);
  const response = await getAnthropic().messages.create({
    model,
    max_tokens: options.maxOutputTokens,
    service_tier: "standard_only",
    system: options.systemPrompt,
    ...(thinking ? { thinking } : {}),
    ...((options.jsonSchema || effort) ? { output_config: {
      ...(effort ? { effort } : {}),
      ...(options.jsonSchema ? { format: { type: "json_schema", schema: options.jsonSchema } } : {}),
    } } : {}),
    messages: [{
      role: "user",
      content: options.content.map((part) => {
        if (part.type === "text") return part;
        if (part.type === "image") {
          return { type: "image", source: { type: "base64", media_type: part.mediaType, data: part.data } };
        }
        return { type: "document", source: { type: "base64", media_type: "application/pdf", data: part.data } };
      }) as Anthropic.ContentBlockParam[],
    }],
  });
  ctx.lastModel = response.model || model;
  return {
    text: response.content.filter((b) => b.type === "text").map((b) => b.text).join(""),
    stopReason: response.stop_reason,
    model: response.model || model,
  };
}
