// ===========================================================================
// The shared AI budget (M8, GRO-13). AI stays free with the published cap: the shared key has a global daily dollar
// ceiling, and when it is spent, reading pauses for everyone without their own key. This module holds the pieces
// the gate in aiContext.ts uses, kept pure (env and clients passed in) so they can be tested:
//   * the ceiling in force, including a time-boxed launch-week ceiling (env; unset = today's behaviour),
//   * the per-call reservation estimate, from the extraction model's price rather than a flat dollar,
//   * how much of the budget is used, and when "Type the date" should lead (above 70%),
//   * the cap-hit alert: a structured log line on every hit, a row per day (0198), and on the first hit of a UTC
//     day an email to AI_CAP_ALERT_EMAIL when that is set.
// The numbers themselves (the launch ceiling, its end, min instances) are the owner's call, set in apphosting.yaml.
// ===========================================================================

import { estimateCost } from "./pricing";

type Env = Record<string, string | undefined>;

const num = (v: string | undefined, d: number) => {
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : d;
};

/** Above this share of the shared budget, setup leads with "Type the date" (G-06). */
export const TYPE_DATE_FIRST_AT = 0.7;

/**
 * The shared key's daily dollar ceiling now. AI_SHARED_DAILY_USD (default 20; 0 turns the global guard off), unless a
 * launch window is configured: AI_LAUNCH_DAILY_USD applies until AI_LAUNCH_UNTIL (an ISO date or time; a bare date
 * means through the end of that UTC day). Both must be set and valid, or the launch setting is ignored, so a typo
 * can never remove the ceiling.
 */
export function sharedDailyUsd(env: Env = process.env, now = new Date()): number {
  const base = num(env.AI_SHARED_DAILY_USD, 20);
  const launch = env.AI_LAUNCH_DAILY_USD ? Number(env.AI_LAUNCH_DAILY_USD) : NaN;
  const untilRaw = env.AI_LAUNCH_UNTIL?.trim();
  if (!untilRaw || !Number.isFinite(launch) || launch <= 0) return base;
  const until = /^\d{4}-\d{2}-\d{2}$/.test(untilRaw) ? Date.parse(`${untilRaw}T23:59:59.999Z`) : Date.parse(untilRaw);
  if (!Number.isFinite(until)) return base;
  return now.getTime() <= until ? launch : base;
}

/** A typical page read: the reading prompt and image in, the structured entries out. */
const TYPICAL_IN = 6_000;
const TYPICAL_OUT = 2_000;

/**
 * The dollars reserved against the ceiling while a shared-key call is in flight (reserve_ai_call), reconciled to
 * the real cost when it finishes. AI_CALL_ESTIMATE_USD overrides; otherwise a typical read at the extraction
 * model's price, so concurrent calls don't close the budget early (the flat $1 overstated an Opus read several
 * times over) and an unknown model still errs high (pricing.ts falls back to the priciest tier).
 */
export function callEstimateUsd(model: string, env: Env = process.env): number {
  const override = env.AI_CALL_ESTIMATE_USD ? Number(env.AI_CALL_ESTIMATE_USD) : NaN;
  if (Number.isFinite(override) && override >= 0) return override;
  return Math.round(estimateCost(model, TYPICAL_IN, TYPICAL_OUT) * 10_000) / 10_000;
}

export type BudgetUse = { spent: number; ceiling: number; used: number; paused: boolean };

/** Share of today's shared budget spent. A ceiling of 0 (guard off) is never used up. */
export function budgetUse(spent: number, ceiling: number): BudgetUse {
  if (ceiling <= 0) return { spent, ceiling, used: 0, paused: false };
  return { spent, ceiling, used: spent / ceiling, paused: spent >= ceiling };
}

/** "Type the date" leads the annual step once 70% of the shared budget is spent (G-06), or when reading is paused. */
export const typeDateFirst = (b: BudgetUse | null) => !!b && (b.paused || b.used >= TYPE_DATE_FIRST_AT);

export type CapKind = "shared_daily_usd" | "user_daily_calls";
export type CapAlertDeps = {
  record: (kind: CapKind, spent: number | null, ceiling: number | null) => Promise<boolean>;
  email: (opts: { to: string; subject: string; html: string; text: string; idempotencyKey?: string }) => Promise<boolean>;
  log: (line: string) => void;
  env?: Env;
  now?: Date;
};

/**
 * A request met a cap. Always a structured log line (a log-based alert can watch `"ai_cap_hit"`); the shared ceiling
 * is also counted per day, and its first hit of the day emails AI_CAP_ALERT_EMAIL when set. Per-user caps are logged
 * only. Never throws: an alert must not change the answer the user gets.
 */
export async function alertCapHit(kind: CapKind, spent: number | null, ceiling: number | null, deps: CapAlertDeps): Promise<{ first: boolean; emailed: boolean }> {
  const now = deps.now ?? new Date();
  deps.log(JSON.stringify({ event: "ai_cap_hit", kind, spent, ceiling, at: now.toISOString() }));
  if (kind !== "shared_daily_usd") return { first: false, emailed: false };
  let first = false;
  try {
    first = await deps.record(kind, spent, ceiling);
  } catch {
    return { first: false, emailed: false };
  }
  const to = (deps.env ?? process.env).AI_CAP_ALERT_EMAIL?.trim();
  if (!first || !to) return { first, emailed: false };
  const day = now.toISOString().slice(0, 10);
  const amounts = spent !== null && ceiling !== null ? ` ($${spent.toFixed(2)} of $${ceiling.toFixed(2)})` : "";
  const text = `The shared AI budget for ${day} (UTC) was reached at ${now.toISOString().slice(11, 16)} UTC${amounts}. Reading is paused for everyone without their own key until spend in the window falls under the ceiling. The admin page shows today's hits.`;
  try {
    const emailed = await deps.email({
      to,
      subject: `MyTailLog: shared AI budget reached (${day})`,
      html: `<p>${text}</p><p><a href="https://mytaillog.com/admin">Open the admin page</a></p>`,
      text,
      idempotencyKey: `ai-cap-${day}`,
    });
    return { first, emailed };
  } catch {
    return { first, emailed: false };
  }
}
