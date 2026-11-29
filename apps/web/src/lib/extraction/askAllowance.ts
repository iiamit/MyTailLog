// The Ask allowance (14 D8): 30 questions per user per rolling 24 hours, separate
// from page reading and the same whether or not the owner brought a key (M8: Ask
// is free, with a published cap). Counted from ai_usage rows the Ask route logs
// (route = "ask"), over the same rolling window the reading cap uses.

export const ASK_DAILY_CAP = 30;
export const ASK_ROUTE = "ask";

const DAY_MS = 24 * 60 * 60 * 1000;

export type AskAllowance = {
  /** Questions asked in the last 24 hours. */
  used: number;
  cap: number;
  left: number;
  /** When the oldest question in the window ages out and frees one; null when none are used. */
  nextFreeAt: string | null;
};

export function askAllowance(rows: { created_at?: string | null }[], now = Date.now()): AskAllowance {
  const inWindow = rows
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
