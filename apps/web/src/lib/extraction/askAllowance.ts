// The Ask allowance (14 D8): 30 questions per user per rolling 24 hours, separate
// from page reading and the same whether or not the owner brought a key (M8: Ask
// is free, with a published cap). Counted from ai_usage rows the Ask route logs
// (route = "ask"), over the same rolling window the reading cap uses.

export const ASK_DAILY_CAP = 30;
export const ASK_ROUTE = "ask";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Model name on an Ask question's row while its answer is still being made. */
export const ASK_PENDING_MODEL = "__ask_pending__";
/**
 * A claimed question whose answer never landed. The route's maxDuration is 60 s, so a
 * pending row older than this belongs to a request that was killed (timeout, crash):
 * it no longer counts as a question, and the next claim deletes it.
 */
export const ASK_PENDING_STALE_MS = 2 * 60 * 1000;

/** Whether an ai_usage row still counts as an Ask question: everything but a stale claim. */
export function countsAsQuestion(row: { model?: string | null; created_at?: string | null }, now = Date.now()): boolean {
  if (row.model !== ASK_PENDING_MODEL) return true;
  const t = row.created_at ? Date.parse(row.created_at) : NaN;
  return Number.isFinite(t) && t > now - ASK_PENDING_STALE_MS;
}

export type AskAllowance = {
  /** Questions asked in the last 24 hours. */
  used: number;
  cap: number;
  left: number;
  /** When the oldest question in the window ages out and frees one; null when none are used. */
  nextFreeAt: string | null;
};

export function askAllowance(rows: { model?: string | null; created_at?: string | null }[], now = Date.now()): AskAllowance {
  const inWindow = rows
    .filter((r) => countsAsQuestion(r, now))
    .map((r) => (r.created_at ? Date.parse(r.created_at) : NaN))
    .filter((t) => Number.isFinite(t) && t > now - DAY_MS);
  const used = inWindow.length;
  const oldest = used ? Math.min(...inWindow) : null;
  return {
    used,
    cap: ASK_DAILY_CAP,
    left: Math.max(0, ASK_DAILY_CAP - used),
    nextFreeAt: oldest == null ? null : new Date(oldest + DAY_MS).toISOString(),
  };
}

/** The allowance after one more question was answered (its ai_usage row may not be written yet). */
export function afterQuestion(a: AskAllowance, now = Date.now()): AskAllowance {
  const used = a.used + 1;
  return {
    used,
    cap: a.cap,
    left: Math.max(0, a.cap - used),
    nextFreeAt: a.nextFreeAt ?? new Date(now + DAY_MS).toISOString(),
  };
}

/** The refusal text when the cap is reached (12 ask.cap). */
export function askCapMessage(a: AskAllowance): string {
  return `${a.used} of ${a.cap} questions asked in the last 24 hours. Search still works.`;
}
