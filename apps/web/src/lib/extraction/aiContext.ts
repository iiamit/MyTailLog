// ===========================================================================
// Per-request AI context + gate.
//
// The Anthropic call sites live deep inside the extraction pipeline / proposal
// helpers. Rather than thread a per-user API key and a usage logger through
// every signature, we stash them in an AsyncLocalStorage the route establishes
// once; getAnthropic() (anthropic.ts) reads the key, and the client wrapper
// reads onUsage. ALS is concurrency-safe — a module global would race across
// simultaneous requests from different users.
//
// prepareAi() is the single gate every AI route calls: it resolves the user's
// own key (if any), enforces the daily call cap (cost-DoS guard), and reports
// whether AI is configured at all.
// ===========================================================================

import { AI_CONSENT_MESSAGE, hasAiConsent } from "./aiConsent";
import { AsyncLocalStorage } from "node:async_hooks";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { decryptSecret } from "@/lib/crypto";
import { createServiceClient } from "@/lib/supabase/service";
import { usageCost, type BillingMetadata } from "./pricing";
import { alertCapHit, budgetUse, callEstimateUsd, sharedDailyUsd, type BudgetUse, type CapKind } from "./aiBudget";
import { EXTRACTION_MODEL } from "./anthropic";
import { OPENAI_HANDWRITING_MODEL } from "./openai";
import { sendEmail } from "@/lib/email";
import { ASK_PENDING_MODEL, ASK_PENDING_STALE_MS, ASK_ROUTE, askAllowance, type AskAllowance } from "./askAllowance";

export { ASK_PENDING_MODEL };

export type AiProvider = "anthropic" | "openai";
export type AiUsage = { provider: AiProvider; model: string; inputTokens: number; outputTokens: number; billing?: BillingMetadata };
type AiCtx = {
  userId: string;
  provider: AiProvider;
  apiKey: string;
  onUsage?: (u: AiUsage) => void | Promise<void>;
  /** The model that answered this request's latest call (set by generateAi), for provenance on the rows it writes. */
  lastModel?: string;
};

const store = new AsyncLocalStorage<AiCtx>();

export function runWithAiContext<T>(ctx: AiCtx, fn: () => Promise<T>): Promise<T> {
  return store.run(ctx, fn);
}

/** The model that answered the latest call in this request, or null outside one. */
export function lastAiModel(): string | null {
  return store.getStore()?.lastModel ?? null;
}

export function currentAiContext(): AiCtx {
  const ctx = store.getStore();
  if (!ctx) throw new Error("AI request context is missing.");
  return ctx;
}

// Usage limits, all env-tunable (change the number + redeploy, no code edit):
//   AI_SHARED_USER_DAILY_CALLS — per-user/day cap on the SHARED key (default 100)
//   AI_OWN_USER_DAILY_CALLS    — per-user/day cap on a user's OWN key (default 1000)
//   AI_SHARED_DAILY_USD        — GLOBAL/day $ ceiling on the shared key across all
//                                users (default 20; 0 disables the global guard)
//   AI_LAUNCH_DAILY_USD + AI_LAUNCH_UNTIL — a time-boxed launch-week ceiling that
//                                replaces it until the given date (aiBudget.ts)
// shortcut: per-user caps bound abuse ACROSS requests — a single scan that fans
// out to many calls isn't throttled mid-request. The global $ ceiling is the
// real bound on total shared-key spend. Check mid-request the first time the
// daily $ ceiling is hit before the day is half over.
const num = (v: string | undefined, d: number) => {
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : d;
};
const SHARED_DAILY_CAP = num(process.env.AI_SHARED_USER_DAILY_CALLS, 100);
const OWN_KEY_DAILY_CAP = num(process.env.AI_OWN_USER_DAILY_CALLS, 1000);
// The global ceiling is read per request: a launch-week ceiling ends on its date without a redeploy.
const sharedUsd = () => sharedDailyUsd();
// Estimated $/request charged against the shared-key ceiling while a call is in flight (reserve_ai_call),
// reconciled to the real cost when the request finishes: a typical read at the shared provider's extraction model
// price, or AI_CALL_ESTIMATE_USD (aiBudget.ts callEstimateUsd).
const callEstimate = (provider: AiProvider) => callEstimateUsd(provider === "openai" ? OPENAI_HANDWRITING_MODEL : EXTRACTION_MODEL);

/**
 * The daily call ceiling that applies to a user, for DISPLAY.
 *
 * Exported from where the cap is enforced so the number someone reads on their
 * profile cannot drift from the number that actually stops them.
 */
export function dailyCallCap(ownKey: boolean): number {
  return ownKey ? OWN_KEY_DAILY_CAP : SHARED_DAILY_CAP;
}

/**
 * Calls inside the window the cap actually counts.
 *
 * It is a ROLLING 24 hours, not a calendar day — reserve_ai_call_v2 counts
 * `created_at > now() - interval '24 hours'`. Allowance therefore returns call
 * by call as each one ages out, which is worth stating plainly: people assume a
 * midnight reset and plan a scanning session around it.
 */
export function callsInLastDay(rows: { created_at?: string | null }[]): number {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  return rows.filter((r) => r.created_at != null && Date.parse(r.created_at) > cutoff).length;
}

type Supabase = SupabaseClient<Database>;

/**
 * The user's own Anthropic key (decrypted), or null if they haven't set one.
 * The ciphertext lives in a private schema PostgREST doesn't expose (0039); it's
 * reachable only via the ai_key_cipher() SECURITY DEFINER function, granted to
 * the service role. userId is the authenticated route's trusted user.id.
 */
export async function getUserAiKey(
  userId: string,
): Promise<{ provider: AiProvider; apiKey: string } | null> {
  const [{ data: cipher }, providerResult] = await Promise.all([
    ledger().rpc("ai_key_cipher", { p_user_id: userId }),
    ledger().rpc("ai_key_provider", { p_user_id: userId }),
  ]);
  const provider = providerResult.data ?? (providerResult.error?.code === "PGRST202" ? "anthropic" : null);
  const apiKey = cipher ? decryptSecret(cipher) : null;
  return apiKey && (provider === "anthropic" || provider === "openai") ? { provider, apiKey } : null;
}

export type AiGate = { provider: AiProvider; apiKey: string; ownKey: boolean } | { error: string; status: number; code?: string };

/** Resolve the key, enforce permission, configuration, and the daily cap. */
export async function prepareAi(supabase: Supabase, userId: string): Promise<AiGate> {
  const userKey = await getUserAiKey(userId);
  const ownKey = Boolean(userKey);
  const { data: configured } = userKey
    ? { data: null }
    : await ledger().from("app_setting").select("value").eq("key", "shared_ai_provider").maybeSingle();
  const sharedProvider = configured?.value ?? process.env.AI_SHARED_PROVIDER ?? "anthropic";
  if (!userKey && !["anthropic", "openai", "disabled"].includes(sharedProvider)) {
    return { error: "Shared AI provider configuration is invalid.", status: 501 };
  }
  if (!userKey && sharedProvider === "disabled") {
    return { error: "Shared AI is disabled. Add your own API key in Settings.", status: 501 };
  }
  const provider: AiProvider = userKey?.provider ?? (sharedProvider === "openai" ? "openai" : "anthropic");
  const apiKey = userKey?.apiKey ?? (provider === "openai" ? process.env.OPENAI_API_KEY : process.env.ANTHROPIC_API_KEY);
  if (!apiKey) return { error: `AI isn't configured for ${provider}. Add your own API key in Settings.`, status: 501 };

  if (!await hasAiConsent(userId, provider)) return { error: AI_CONSENT_MESSAGE, status: 403, code: "ai_consent_required" };
  const cap = ownKey ? OWN_KEY_DAILY_CAP : SHARED_DAILY_CAP;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { count } = await supabase
    .from("ai_usage")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .gte("created_at", since);

  if ((count ?? 0) >= cap) {
    void noteCapHit("user_daily_calls", null, null);
    return {
      error: ownKey
        ? `Daily AI limit reached (${cap} calls). Try again tomorrow.`
        : `Daily AI limit reached (${cap} calls). Add your own API key in Settings to raise it.`,
      status: 429,
    };
  }

  // Global ceiling on the SHARED key only (own-key spend is the user's own).
  const ceiling = sharedUsd();
  if (!ownKey && ceiling > 0) {
    const { data: spentToday } = await supabase.rpc("shared_key_cost_today");
    if (Number(spentToday ?? 0) >= ceiling) {
      await noteCapHit("shared_daily_usd", Number(spentToday ?? 0), ceiling);
      return {
        error:
          "The app's shared AI budget for today is used up. Add your own API key in Settings to keep using AI.",
        status: 429,
      };
    }
  }

  return { provider, apiKey, ownKey };
}

/** The shared key is switched off or its daily $ ceiling is spent: reading waits for everyone without their own key. */
export async function sharedAiPaused(supabase: Supabase): Promise<boolean> {
  const { data: configured } = await ledger().from("app_setting").select("value").eq("key", "shared_ai_provider").maybeSingle();
  if ((configured?.value ?? process.env.AI_SHARED_PROVIDER) === "disabled") return true;
  const ceiling = sharedUsd();
  if (ceiling <= 0) return false;
  const { data: spentToday } = await supabase.rpc("shared_key_cost_today");
  return Number(spentToday ?? 0) >= ceiling;
}

/**
 * How much of today's shared budget is spent, for screens that adapt to it (setup leads with "Type the date" above
 * 70%). Null when the shared key is off or unreadable: callers then keep their normal layout.
 */
export async function sharedBudgetUse(supabase: Supabase): Promise<BudgetUse | null> {
  try {
    const { data: spentToday, error } = await supabase.rpc("shared_key_cost_today");
    if (error) return null;
    return budgetUse(Number(spentToday ?? 0), sharedUsd());
  } catch {
    return null;
  }
}

/** The cap-hit alert (aiBudget.ts alertCapHit) wired to the ledger, the email sender and the log. Never throws. */
export async function noteCapHit(kind: CapKind, spent: number | null, ceiling: number | null): Promise<void> {
  try {
    await alertCapHit(kind, spent, ceiling, {
      record: async (k, s, c) => {
        const { data, error } = await ledger().rpc("record_ai_cap_hit", { p_kind: k, p_spent: s, p_ceiling: c });
        if (error) throw error;
        return data === true;
      },
      email: sendEmail,
      log: (line) => console.error(`[ai-cap] ${line}`),
    });
  } catch (err) {
    console.error("ai cap alert failed", err);
  }
}

// The ledger is written ONLY by the service-role client (RLS-bypass), never the
// user's client — direct client inserts are revoked (migration 0032). This is
// what makes the shared-key $ ceiling (shared_key_cost_today) trustworthy: a
// signed-in user has no write path to poison it (forge a negative cost to bypass
// the ceiling, or a huge cost to DoS every shared-key user). Token counts here
// come from the real Anthropic response in the route, so a service write is safe.
let ledgerClient: ReturnType<typeof createServiceClient> | null = null;
const ledger = () => (ledgerClient ??= createServiceClient());

// Atomically reserve one AI call against the caps BEFORE the model runs (fixes
// the check-then-act race in prepareAi). Returns a reservation id to release
// when the request finishes, or null if a cap/ceiling is already reached. Called
// via the service-role client because reserve_ai_call writes ai_usage (client
// insert revoked, 0032) and must run with server-trusted args. Fails CLOSED:
// any error → no reservation → the route denies the call.
export async function reserveAiCall(userId: string, ownKey: boolean, provider: AiProvider): Promise<string | null> {
  const cap = ownKey ? OWN_KEY_DAILY_CAP : SHARED_DAILY_CAP;
  try {
    const { data, error } = await ledger().rpc("reserve_ai_call_v2", {
      p_user_id: userId,
      p_cap: cap,
      p_usd_cap: ownKey ? 0 : sharedUsd(),
      p_own_key: ownKey,
      p_estimate: ownKey ? 0 : callEstimate(provider),
      p_provider: provider,
    });
    if (error?.code === "PGRST202") {
      const fallback = await ledger().rpc("reserve_ai_call", {
        p_user_id: userId,
        p_cap: cap,
        p_usd_cap: ownKey ? 0 : sharedUsd(),
        p_own_key: ownKey,
        p_estimate: ownKey ? 0 : callEstimate(provider),
      });
      if (!fallback.error) return fallback.data ?? null;
    }
    if (error) {
      console.error("reserve_ai_call failed", error);
      return null;
    }
    // Refused with no error: a cap was met. When it is the shared ceiling, raise the alert.
    if (!data && !ownKey) await noteSharedCeiling();
    return data ?? null;
  } catch (err) {
    console.error("reserve_ai_call threw", err);
    return null;
  }
}

/** After a refused reservation: if the shared ceiling is what was met, alert (the per-user cap is logged by prepareAi). */
async function noteSharedCeiling(): Promise<void> {
  const ceiling = sharedUsd();
  if (ceiling <= 0) return;
  try {
    const { data } = await ledger().rpc("shared_key_cost_today");
    if (Number(data ?? 0) >= ceiling) await noteCapHit("shared_daily_usd", Number(data ?? 0), ceiling);
  } catch {
    // The alert is best effort.
  }
}

/** The 429 message when reserveAiCall returns null (a cap/ceiling was reached). */
export function aiBudgetMessage(ownKey: boolean): string {
  return ownKey
    ? "Daily AI limit reached. Try again tomorrow."
    : "Daily AI limit reached. Add your own API key in Settings to raise it.";
}

/** Release a reservation (delete the placeholder row). Never throws. */
export async function releaseAiReservation(id: string | null): Promise<void> {
  if (!id) return;
  try {
    await ledger().from("ai_usage").delete().eq("id", id);
  } catch (err) {
    console.error("release ai reservation failed", err);
  }
}

/** Record one model call. Never throws — logging must not fail the AI response. */
export async function logAiUsage(
  userId: string,
  route: string,
  usage: AiUsage,
  ownKey: boolean,
): Promise<void> {
  try {
    const row = { user_id: userId, route, ...usageColumns(usage, ownKey) };
    const { error } = await ledger().from("ai_usage").insert(row);
    if (error?.code === "PGRST204") {
      const legacyRow: Partial<typeof row> = { ...row };
      delete legacyRow.provider;
      delete legacyRow.billing_metadata;
      await ledger().from("ai_usage").insert(legacyRow);
    }
  } catch (err) {
    console.error("ai_usage insert failed", err);
  }
}

function usageColumns(usage: AiUsage, ownKey: boolean) {
  const { standardCost, budgetCost } = usageCost(usage);
  return {
    model: usage.model,
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
    cost_usd: budgetCost,
    billing_metadata: {
      ...usage.billing,
      standard_cost_usd: standardCost,
      pricing_date: "2026-12-17",
      cost_basis: usage.provider === "openai" && usage.billing?.payer === "openai"
        ? "provider_sponsored" : "token_rate_estimate",
    },
    used_own_key: ownKey,
    provider: usage.provider,
  };
}

const ASK_WINDOW_MS = 24 * 60 * 60 * 1000;

export type AskReservation =
  | { ok: true; id: string; allowance: AskAllowance }
  | { ok: false; allowance: AskAllowance | null };

/**
 * Claim one Ask question (14 D8) before the model runs, so parallel requests can't
 * get past the 30/day cap. Insert-then-count: the question's ai_usage row (route
 * "ask") is written first, then every Ask row in the window is counted. Each
 * request counts after its own insert committed, so the k-th row to land sees at
 * least k rows, and at most `cap` requests ever pass; a burst over the cap can
 * only refuse too many, never too few. A refused claim deletes its row.
 *
 * `allowance` is what was left BEFORE this question (afterQuestion() gives the
 * reply's value). Fails closed: a ledger error refuses with `allowance: null`.
 * On success the row becomes the question's real usage row via askUsageLogger().
 *
 * A claim left behind by a killed request (older than ASK_PENDING_STALE_MS) is not
 * counted and is deleted here, so it neither uses up a question for 24 hours nor
 * holds one of the shared per-user call slots reserve_ai_call_v2 counts.
 */
export async function reserveAskQuestion(userId: string, now = Date.now()): Promise<AskReservation> {
  try {
    const { error: sweepError } = await ledger()
      .from("ai_usage")
      .delete()
      .eq("user_id", userId)
      .eq("route", ASK_ROUTE)
      .eq("model", ASK_PENDING_MODEL)
      .lt("created_at", new Date(now - ASK_PENDING_STALE_MS).toISOString());
    if (sweepError) console.error("ask stale claim sweep failed", sweepError);
    const { data, error } = await ledger()
      .from("ai_usage")
      .insert({ user_id: userId, route: ASK_ROUTE, model: ASK_PENDING_MODEL, cost_usd: 0, created_at: new Date(now).toISOString() })
      .select("id")
      .single();
    if (error || !data) {
      console.error("ask reservation insert failed", error);
      return { ok: false, allowance: null };
    }
    const id = String(data.id);
    const { data: rows, error: countError } = await ledger()
      .from("ai_usage")
      .select("id, model, created_at")
      .eq("user_id", userId)
      .eq("route", ASK_ROUTE)
      .gt("created_at", new Date(now - ASK_WINDOW_MS).toISOString());
    if (countError || !rows) {
      console.error("ask reservation count failed", countError);
      await releaseAiReservation(id);
      return { ok: false, allowance: null };
    }
    const others = rows.filter((r) => r.id !== id);
    const before = askAllowance(others, now);
    if (askAllowance(rows, now).used > before.cap) {
      await releaseAiReservation(id);
      return { ok: false, allowance: { ...before, left: 0 } };
    }
    return { ok: true, id, allowance: before };
  } catch (err) {
    console.error("ask reservation threw", err);
    return { ok: false, allowance: null };
  }
}

/**
 * The onUsage logger for an Ask question: the first model call fills in the
 * claimed row (so the question counts once), any later call logs its own row.
 * `used()` says whether the claim now holds real usage; if not, the route
 * releases it when the call fails, so a failed question does not count.
 */
export function askUsageLogger(reservationId: string, userId: string, ownKey: boolean) {
  let filled = false;
  return {
    used: () => filled,
    log: async (usage: AiUsage) => {
      if (filled) return logAiUsage(userId, ASK_ROUTE, usage, ownKey);
      filled = true;
      try {
        const { error } = await ledger().from("ai_usage").update(usageColumns(usage, ownKey)).eq("id", reservationId);
        if (error) console.error("ask usage update failed", error);
      } catch (err) {
        console.error("ask usage update threw", err);
      }
    },
  };
}
