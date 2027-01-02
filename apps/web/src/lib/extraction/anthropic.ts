// ===========================================================================
// Anthropic client — the one paid line item (see README "Costs"). The key is
// server-only (ANTHROPIC_API_KEY, no NEXT_PUBLIC_ prefix) so it never reaches
// the browser. Model is overridable via EXTRACTION_MODEL so an operator can
// trade cost for capability on their own instance without a code change — the
// default is Anthropic's most capable model, which is the right default for
// reading messy handwriting; downgrading is the operator's call.
// ===========================================================================

import { currentReaderExecution, readerRemainingMs, withReaderCleanup } from "./readerExecution";
import Anthropic from "@anthropic-ai/sdk";
import { currentAiContext } from "./aiContext";

// Vision / handwriting extraction needs a strong model — default to the most
// capable. Overridable so an operator can trade cost for capability.
export const EXTRACTION_MODEL = process.env.EXTRACTION_MODEL || "claude-opus-5-5";

// Text-only reasoning over ALREADY-extracted entries (Q&A, and — pending the
// model audit — equipment/maintenance detection) doesn't need a vision-grade
// model. Default to the cheapest capable model; override via TEXT_MODEL.
export const TEXT_MODEL = process.env.TEXT_MODEL || "claude-haiku-4-5";

export function extractionConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY);
}

// Adaptive thinking + `effort` exist only on 4.6+ / 5-gen models. Haiku 4.5
// rejects both (400), but supports json_schema structured outputs. So the
// request builder must gate these params on the model, letting TEXT_MODEL point
// at Opus, Sonnet 5, OR Haiku 4.5 without breaking.
const ADAPTIVE_MODEL = /opus-4-[6-9]|sonnet-5|sonnet-4-6|fable-5|mythos-5/;

export function reasoningParams(model: string): {
  thinking?: { type: "adaptive" };
  effort?: "medium";
} {
  if (/opus-5-5(?:-|$)/.test(model)) return { effort: "medium" }; // Always adaptive; rejects thinking overrides.
  return ADAPTIVE_MODEL.test(model)
    ? { thinking: { type: "adaptive" }, effort: "medium" }
    : {};
}

// Wrap messages.create so every (non-streaming) call reports token usage to the
// request's onUsage logger. Only awaited-object calls are made here; streaming
// isn't used. ponytail: monkey-patch over a subclass — one method, one place.
function withUsageLogging(c: Anthropic): Anthropic {
  const orig = c.messages.create.bind(c.messages);
  c.messages.create = (async (body: Anthropic.MessageCreateParamsNonStreaming, opts?: unknown) => {
    const reader = currentReaderExecution();
    const supplied = opts as { signal?: AbortSignal; timeout?: number } | undefined;
    const res = await orig(body, (reader ? {
      ...supplied,
      signal: supplied?.signal ? AbortSignal.any([supplied.signal, reader.signal]) : reader.signal,
      timeout: Math.max(1, Math.min(supplied?.timeout ?? Infinity, readerRemainingMs())),
      maxRetries: 0, // The durable reader queue owns retries; never repeat an ambiguous paid call here.
    } : opts) as never).catch((error: unknown) => {
      // The SDK replaces the AbortSignal reason with its own typed error.
      // Restore only our cancellation, never a later usage/persistence failure.
      if (reader?.signal.aborted && error instanceof Anthropic.APIUserAbortError) throw reader.signal.reason;
      throw error;
    });
    const { onUsage } = currentAiContext();
    if (onUsage && res && typeof res === "object" && "usage" in res && res.usage) {
      await withReaderCleanup(async () => onUsage({
        provider: "anthropic",
        model: res.model || String(body.model),
        inputTokens: res.usage.input_tokens ?? 0,
        outputTokens: res.usage.output_tokens ?? 0,
        billing: {
          cachedInputTokens: res.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
          cacheWriteShortTokens: res.usage.cache_creation?.ephemeral_5m_input_tokens ?? 0,
          cacheWriteLongTokens: res.usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
          responseId: res.id,
          ...(res.usage.service_tier && { serviceTier: res.usage.service_tier }),
        },
      }));
    }
    return res;
  }) as typeof c.messages.create;
  return c;
}

let serverClient: Anthropic | null = null;

// --- E2E stub helpers (only reachable when E2E_STUB_AI is set) --------------

/** The user turn's text, whatever content shape the caller used. */
function stubPromptText(body: Anthropic.MessageCreateParamsNonStreaming): string {
  const content = body.messages?.[0]?.content;
  if (typeof content === "string") return content;
  return (Array.isArray(content) ? content : [])
    .map((b) => (b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : ""))
    .join("\n");
}

// Exact header names only. A real header the dictionary doesn't list stays
// "ignore" — the stub must never be MORE permissive than the model it stands in
// for (the ADS-B lesson: a lenient stub shipped a permanently-broken request).
const STUB_HEADERS: Record<string, string> = {
  date: "entry_date", "work date": "entry_date", workdate: "entry_date",
  description: "description", squawk: "description", notes: "work_performed",
  "work performed": "work_performed", parts: "parts",
  hobbs: "hobbs", tach: "tach", "tach out": "tach",
  airframe: "airframe", tt: "airframe", "total time": "airframe",
  mechanic: "signature_name", "a&p": "signature_name", signature: "signature_name",
  cert: "mechanic_cert_number", "cert #": "mechanic_cert_number",
  ad: "ad_refs", "ad refs": "ad_refs", sb: "sb_refs", "sb refs": "sb_refs",
};

function stubColumnMapping(prompt: string): { index: number; field: string; confidence: number }[] {
  const line = /^Header: (\[.*\])$/m.exec(prompt);
  let header: string[] = [];
  try {
    header = line ? (JSON.parse(line[1]) as string[]) : [];
  } catch {
    header = [];
  }
  const claimed = new Set<string>();
  return header.map((h, index) => {
    const field = STUB_HEADERS[String(h).trim().toLowerCase()] ?? "ignore";
    if (field === "ignore" || claimed.has(field)) return { index, field: "ignore", confidence: 0 };
    claimed.add(field);
    return { index, field, confidence: 0.9 };
  });
}

/** The annual date the stubbed page read returns (e2e/v2-setup.spec.ts checks it). */
const E2E_STUB_ANNUAL_DATE = "2026-07-14";

// E2E test double: when E2E_STUB_AI is set (ONLY in the Playwright test env —
// never in prod/apphosting.yaml), getAnthropic returns this instead of a real
// client, so AI flows are deterministic and free. Returns canned JSON shaped for
// the calling context (keyed on the request's output schema; default = the ask
// {answer,citations} shape). Extend the branches as more AI flows get E2E tests.
function e2eStubClient(): Anthropic {
  const create = async (body: Anthropic.MessageCreateParamsNonStreaming) => {
    const schema = (body as { output_config?: { format?: { schema?: { properties?: Record<string, unknown> } } } })
      .output_config?.format?.schema;
    const props = schema?.properties ?? {};
    // Only the explicit synthetic oil PDF is classified; unrelated fixtures retain their existing responses.
    const oilFixture = body.messages.some((message) => Array.isArray(message.content) && message.content.some((block) =>
      block.type === "document" && block.source.type === "base64" && Buffer.from(block.source.data, "base64").includes(Buffer.from("% MyTailLog E2E oil report")),
    ));
    let text: string;
    if ("columns" in props) {
      // CSV column mapping. Derived from the REAL header in the prompt, by exact
      // normalized name, with everything unrecognized left as "ignore" — so the
      // stub can never make the route accept a file the real model wouldn't
      // (a file whose columns it can't name still fails the route's own
      // "map a Date column" check). Deliberately dumber than production.
      text = JSON.stringify({ columns: stubColumnMapping(stubPromptText(body)) });
    } else if ("entries" in props && "raw_text" in props) {
      // Logbook page read (setup's "Find it on a scanned page", W-SETUP-01): one dated annual sign-off. It lands
      // AI-read and unconfirmed like any real read; only the owner's "That's right" moves the annual.
      const description = "Annual inspection completed IAW 14 CFR Part 43 Appendix D. Aircraft found airworthy.";
      text = JSON.stringify({
        detected_page_count: 1,
        raw_text: description,
        unread_rotated_content: false,
        content_kinds: [],
        identity_suggestions: [],
        entries: [{
          entry_date: E2E_STUB_ANNUAL_DATE, hobbs: null, tach: 1204.6, description, work_performed: null, parts: null,
          signature_name: "E2E Inspector", mechanic_cert_number: null, ad_refs: [], sb_refs: [],
          confidence: 0.9, field_confidence: [], field_boxes: [], continues_next: false, is_continuation: false,
        }],
      });
    } else if ("forms" in props && "page_count" in props) {
      // Blank PDF fixtures have no Form 337; source page counts still come from the real PDF parser.
      text = JSON.stringify({ page_count: 1, forms: [], warnings: [] });
    } else if ("kind" in props && "vendor" in props && oilFixture) {
      text = JSON.stringify({ kind: "oil_report", date: "", currency: "", amount: "", vendor: "", notes: "" });
    } else if ("samples" in props) {
      // oil analysis report
      text = JSON.stringify({
        lab: "E2E Lab", lab_number: "E2E-1", tail_number: null, oil_type: "Stub 20W50",
        report_date: "2026-01-01", lab_comments: "Stub report.",
        universal_averages: [{ element: "iron", ppm: 20 }], confidence: 1, raw_text: "stub",
        samples: [{
          sample_date: "2026-01-01", oil_hours: 25, engine_hours: 500, oil_added_quarts: 1,
          sample_number: "E2E-1", elements_ppm: [{ element: "iron", ppm: 30 }], oil_properties: [],
        }],
      });
    } else {
      // ask (no schema) and any not-yet-stubbed flow
      text = JSON.stringify({ answer: "E2E stubbed answer.", citations: [1] });
    }
    return {
      id: "e2e-stub", type: "message", role: "assistant", model: String(body.model),
      content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    } as unknown as Anthropic.Message;
  };
  return { messages: { create } } as unknown as Anthropic;
}

/**
 * Construct the Anthropic client for the current request. Uses the user's own
 * key from the request context (BYOK) when present; otherwise the shared
 * server key. Throws a clear error if neither is available.
 */
export function getAnthropic(): Anthropic {
  if (process.env.E2E_STUB_AI) return withUsageLogging(e2eStubClient());
  const { apiKey } = currentAiContext();
  if (apiKey) return withUsageLogging(new Anthropic({ apiKey }));
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error(
      "No Anthropic key available. Set ANTHROPIC_API_KEY, or add your own key in Settings.",
    );
  }
  if (!serverClient) serverClient = withUsageLogging(new Anthropic());
  return serverClient;
}
