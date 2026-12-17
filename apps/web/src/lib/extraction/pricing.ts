// USD per million tokens at standard provider rates. Update with model changes.
// Unknown models retain the legacy Opus ceiling rather than assuming a cheap tier.
export type BillingMetadata = {
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  cacheWriteShortTokens?: number;
  cacheWriteLongTokens?: number;
  serviceTier?: string;
  payer?: string;
  responseId?: string;
};
type Price = { in: number; out: number; read: number; write: number; longWrite: number };
const TIERS: Array<{ match: RegExp; price: Price }> = [
  { match: /opus-5-5(?:-|$)/, price: { in: 4, out: 20, read: 0.2, write: 5, longWrite: 8 } },
  { match: /opus-4-[5-8](?:-|$)/, price: { in: 5, out: 25, read: 0.5, write: 6.25, longWrite: 10 } },
  { match: /sonnet-5(?:-\d{8})?$/, price: { in: 2, out: 10, read: 0.2, write: 2.5, longWrite: 4 } },
  { match: /sonnet-4(?:-[56])?(?:-\d{8})?$/, price: { in: 3, out: 15, read: 0.3, write: 3.75, longWrite: 6 } },
  { match: /haiku-4-5(?:-\d{8})?$/, price: { in: 1, out: 5, read: 0.1, write: 1.25, longWrite: 2 } },
  { match: /gpt-6\.1-sol(?:-|$)/, price: { in: 2, out: 10, read: 0.1, write: 2.5, longWrite: 5 } },
  { match: /gpt-5\.6-sol(?:-|$)/, price: { in: 5, out: 30, read: 0.5, write: 6.25, longWrite: 12.5 } },
  { match: /gpt-5\.6-terra(?:-|$)/, price: { in: 2, out: 12, read: 0.2, write: 2.5, longWrite: 5 } },
  { match: /gpt-5\.6-luna(?:-|$)/, price: { in: 0.2, out: 1.2, read: 0.02, write: 0.25, longWrite: 0.5 } },
];
const FALLBACK: Price = { in: 15, out: 75, read: 1.5, write: 18.75, longWrite: 30 };
function priceFor(model: string, inputTokens: number): Price {
  const p = TIERS.find((t) => t.match.test(model))?.price ?? FALLBACK;
  // These Sol models price the whole call at long-context rates above 272K input,
  // including cache reads/writes in that threshold. Output already includes reasoning.
  return /gpt-(?:5\.6|6\.1)-sol(?:-|$)/.test(model) && inputTokens > 272_000
    ? { in: p.in * 2, out: p.out * 1.5, read: p.read * 2, write: p.write * 2, longWrite: p.longWrite * 2 }
    : p;
}
const tokens = (n: number | undefined) => typeof n === "number" && Number.isFinite(n) ? Math.max(0, n) : 0;

/** Conservative uncached estimate, also used before a call reserves budget. */
export function estimateCost(model: string, inputTokens: number, outputTokens: number): number {
  const p = priceFor(model, inputTokens);
  return (tokens(inputTokens) * p.in + tokens(outputTokens) * p.out) / 1_000_000;
}

/** Response-based standard cost and budget charge; credits are recognized only when explicitly reported. */
export function usageCost(usage: {
  provider: "anthropic" | "openai"; model: string; inputTokens: number; outputTokens: number;
  billing?: BillingMetadata;
}): { standardCost: number; budgetCost: number } {
  const p = priceFor(usage.model, usage.inputTokens);
  const b = usage.billing ?? {};
  const read = tokens(b.cachedInputTokens);
  const shortWrite = tokens(b.cacheWriteShortTokens);
  const longWrite = tokens(b.cacheWriteLongTokens);
  // An unclassified write is charged at the longer-lived (higher) rate.
  const write = Math.max(tokens(b.cacheWriteTokens), shortWrite + longWrite);
  const unclassified = Math.max(0, write - shortWrite - longWrite);
  // Anthropic's input_tokens excludes cache tokens. OpenAI's includes them.
  const invalidCache = [b.cachedInputTokens, b.cacheWriteTokens, b.cacheWriteShortTokens, b.cacheWriteLongTokens]
    .some((n) => n !== undefined && (typeof n !== "number" || !Number.isFinite(n) || n < 0))
    || (usage.provider === "openai" && read + write > tokens(usage.inputTokens));
  if (invalidCache) {
    // Inconsistent cache counters are not safe to discount. Retain known counts at
    // the highest input rate until provider billing can reconcile the response.
    const standardCost = ((tokens(usage.inputTokens) + read + write) * Math.max(p.in, p.read, p.write, p.longWrite)
      + tokens(usage.outputTokens) * p.out) / 1_000_000;
    return { standardCost, budgetCost: usage.provider === "openai" && b.payer === "openai" ? 0 : standardCost };
  }
  const input = usage.provider === "openai"
    ? Math.max(0, tokens(usage.inputTokens) - read - write) : tokens(usage.inputTokens);
  const standardCost = (input * p.in + read * p.read + shortWrite * p.write
    + (longWrite + unclassified) * p.longWrite + tokens(usage.outputTokens) * p.out) / 1_000_000;
  return { standardCost, budgetCost: usage.provider === "openai" && b.payer === "openai" ? 0 : standardCost };
}
