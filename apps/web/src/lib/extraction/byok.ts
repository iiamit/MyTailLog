// ===========================================================================
// Bring your own key, guided (M8, GRO-13): where each provider makes an API key, what one looks like, and a check
// that a pasted key is accepted before the owner relies on it. The check lists the provider's models, which costs
// nothing and reads no data. Pure apart from `fetch`, which the caller passes in.
// ===========================================================================

export type KeyProvider = "anthropic" | "openai";

export const KEY_GUIDE: Record<KeyProvider, { name: string; consoleUrl: string; billingUrl: string; prefix: string }> = {
  anthropic: {
    name: "Anthropic",
    consoleUrl: "https://console.anthropic.com/settings/keys",
    billingUrl: "https://console.anthropic.com/settings/billing",
    prefix: "sk-ant-",
  },
  openai: {
    name: "OpenAI",
    consoleUrl: "https://platform.openai.com/api-keys",
    billingUrl: "https://platform.openai.com/settings/organization/billing/overview",
    prefix: "sk-",
  },
};

export type KeyCheck = { ok: true } | { ok: false; reason: "format" | "refused" | "no_credit" | "unreachable"; message: string };

/** Ask the provider whether it accepts `key`. A network problem is "unreachable", never a verdict on the key. */
export async function checkAiKey(provider: KeyProvider, key: string, fetchImpl: typeof fetch = fetch): Promise<KeyCheck> {
  const g = KEY_GUIDE[provider];
  const k = key.trim();
  if (!k.startsWith(g.prefix) || k.length < 20 || /\s/.test(k)) {
    return { ok: false, reason: "format", message: `${g.name} API keys start with ${g.prefix}. Copy the whole key from the ${g.name} console.` };
  }
  const req: { url: string; headers: Record<string, string> } =
    provider === "anthropic"
      ? { url: "https://api.anthropic.com/v1/models?limit=1", headers: { "x-api-key": k, "anthropic-version": "2023-06-01" } }
      : { url: "https://api.openai.com/v1/models", headers: { Authorization: `Bearer ${k}` } };
  let res: Response;
  try {
    res = await fetchImpl(req.url, { method: "GET", headers: req.headers, signal: AbortSignal.timeout(8000) });
  } catch {
    return { ok: false, reason: "unreachable", message: `We couldn't reach ${g.name} to check the key. You can still save it.` };
  }
  if (res.ok) return { ok: true };
  if (res.status === 401 || res.status === 403) {
    return { ok: false, reason: "refused", message: `${g.name} didn't accept this key. Check that you copied all of it, or make a new one.` };
  }
  if (res.status === 402 || res.status === 429) {
    return { ok: false, reason: "no_credit", message: `${g.name} accepted the key but won't run it yet. Add credit in ${g.name}'s billing settings.` };
  }
  return { ok: false, reason: "unreachable", message: `${g.name} didn't answer the check (${res.status}). You can still save the key.` };
}
