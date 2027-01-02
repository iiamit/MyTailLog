import { currentReaderExecution, readerFetch, withReaderCleanup } from "./readerExecution";
import type { BillingMetadata } from "./pricing";

export const OPENAI_HANDWRITING_MODEL =
  process.env.OPENAI_HANDWRITING_MODEL || process.env.OPENAI_EXTRACTION_MODEL || "gpt-6.1-sol";
export const OPENAI_OCR_MODEL = process.env.OPENAI_OCR_MODEL || "gpt-5.6-luna";
export const OPENAI_TEXT_MODEL = process.env.OPENAI_TEXT_MODEL || "gpt-5.6-luna";

export type OpenAiContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mediaType: string }
  | { type: "pdf"; data: string; filename?: string };

export interface OpenAiResponseOptions {
  apiKey: string;
  content: OpenAiContent[];
  systemPrompt?: string;
  jsonSchema?: Record<string, unknown>;
  modelKind: "text" | "ocr" | "handwriting";
  maxOutputTokens: number;
  onUsage?: (usage: OpenAiResponseResult["usage"], model: string) => void | Promise<void>;
}

export interface OpenAiResponseResult {
  text: string;
  model: string;
  usage: { inputTokens: number; outputTokens: number; billing?: BillingMetadata };
}

type ResponsePayload = {
  model?: unknown;
  output_text?: unknown;
  output?: Array<{ content?: Array<{ type?: unknown; text?: unknown }> }>;
  id?: string;
  service_tier?: string;
  billing?: { payer?: string };
  usage?: {
    input_tokens?: unknown; output_tokens?: unknown;
    input_tokens_details?: {
      cached_tokens?: number; cache_write_tokens?: number;
      cache_write_tokens_details?: { ttl_30m_tokens?: number; ttl_12h_tokens?: number };
    };
  };
};

function outputText(payload: ResponsePayload): string {
  if (typeof payload.output_text === "string") return payload.output_text;
  return (payload.output ?? [])
    .flatMap((item) => item.content ?? [])
    .filter((item) => item.type === "output_text" && typeof item.text === "string")
    .map((item) => item.text as string)
    .join("");
}

// Only refusals the provider sends before doing (and billing) the work: a rate limit, an overload, a request
// timeout. A 500, 502 or 504 may come after the model ran, so a retry could charge the shared key twice.
const RETRY_STATUS = new Set([408, 429, 503]);
// Connection errors where the request never reached the provider. A reset or a closed socket may come after it
// was sent, so those are not retried either.
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);

function neverSent(err: unknown): boolean {
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause;
  const code = cause?.code ?? (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && NOT_SENT.has(code);
}

/**
 * POST with up to `retries` more tries when the provider refused before doing the work (GRO-13): a rate limit,
 * an overload, or a connection that never opened. The Anthropic SDK already retries; this gives the OpenAI
 * transport the same, without risking a second billed run of a non-idempotent POST. Waits for Retry-After when
 * the provider sends one (capped at 10 s), else 1 s then 2 s. A refused key, a bad request, a server error and an
 * aborted request are never retried.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  opts: { retries?: number; sleep?: (ms: number) => Promise<void>; fetchImpl?: typeof fetch } = {},
): Promise<Response> {
  const retries = currentReaderExecution() ? 0 : opts.retries ?? 2;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const doFetch = opts.fetchImpl ?? readerFetch;
  for (let attempt = 0; ; attempt++) {
    let res: Response | null = null;
    try {
      res = await doFetch(url, init);
    } catch (err) {
      if (attempt >= retries || init.signal?.aborted || !neverSent(err)) throw err;
    }
    if (res && (!RETRY_STATUS.has(res.status) || attempt >= retries || init.signal?.aborted)) return res;
    const header = res?.headers.get("retry-after");
    const after = header ? Number(header) : NaN;
    await sleep(Number.isFinite(after) && after >= 0 ? Math.min(after, 10) * 1000 : 1000 * 2 ** attempt);
    if (init.signal?.aborted) {
      if (res) return res;
      throw init.signal.reason ?? new Error("aborted");
    }
  }
}

/** Minimal Responses API transport shared by OpenAI BYOK and platform-key calls. */
export async function openAiResponse({
  apiKey,
  content,
  systemPrompt,
  jsonSchema,
  modelKind,
  maxOutputTokens,
  onUsage,
}: OpenAiResponseOptions): Promise<OpenAiResponseResult> {
  const model = modelKind === "handwriting"
    ? OPENAI_HANDWRITING_MODEL
    : modelKind === "ocr" ? OPENAI_OCR_MODEL : OPENAI_TEXT_MODEL;
  const input = [
    ...(systemPrompt
      ? [{ role: "system", content: [{ type: "input_text", text: systemPrompt }] }]
      : []),
    {
      role: "user",
      content: content.map((item) => {
        if (item.type === "text") return { type: "input_text", text: item.text };
        const dataUrl = `data:${item.type === "pdf" ? "application/pdf" : item.mediaType};base64,${item.data}`;
        return item.type === "pdf"
          ? { type: "input_file", file_data: dataUrl, filename: item.filename || "document.pdf" }
          : { type: "input_image", image_url: dataUrl };
      }),
    },
  ];

  const response = await fetchWithRetry("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      store: false,
      service_tier: "default",
      input,
      max_output_tokens: maxOutputTokens,
      ...(model === "gpt-6.1-sol" && { reasoning: { effort: "medium" } }),
      ...(jsonSchema && {
        text: {
          format: {
            type: "json_schema",
            name: "extraction_response",
            schema: jsonSchema,
            strict: true,
          },
        },
      }),
    }),
  });

  if (!response.ok) throw new Error(`OpenAI request failed (${response.status})`);
  const payload = (await response.json()) as ResponsePayload;
  const text = outputText(payload);

  const details = payload.usage?.input_tokens_details;
  const billing: BillingMetadata | undefined = details || payload.billing || payload.id || payload.service_tier ? {
    ...(details && {
      cachedInputTokens: details.cached_tokens,
      cacheWriteTokens: details.cache_write_tokens,
      cacheWriteShortTokens: details.cache_write_tokens_details?.ttl_30m_tokens,
      cacheWriteLongTokens: details.cache_write_tokens_details?.ttl_12h_tokens,
    }),
    ...(payload.billing?.payer && { payer: payload.billing.payer }),
    ...(payload.id && { responseId: payload.id }),
    ...(payload.service_tier && { serviceTier: payload.service_tier }),
  } : undefined;
  const result = {
    text,
    model: typeof payload.model === "string" ? payload.model : model,
    usage: {
      ...(billing && { billing }),
      inputTokens:
        typeof payload.usage?.input_tokens === "number" ? payload.usage.input_tokens : 0,
      outputTokens:
        typeof payload.usage?.output_tokens === "number" ? payload.usage.output_tokens : 0,
    },
  };
  // An empty/refused response may still be billed. Settle usage before preserving the error.
  await withReaderCleanup(async () => { await onUsage?.(result.usage, result.model); });
  if (!text) throw new Error("OpenAI response contained no text output");
  return result;
}
