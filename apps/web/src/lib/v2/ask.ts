/**
 * W-ASK-01 Search and Ask: what Enter does (04 W-ASK-01, D8). Words run the free full-text search of confirmed
 * entries; only text that reads as a question goes to the reader (an AI call that spends the Ask allowance).
 */

const QUESTION = /^(who|what|when|where|why|how|which|whose|whom|did|do|does|has|have|had|is|are|was|were|can|could|should|will|would)\b|\?\s*$/i;

/** True when the text reads as a question: it starts with a question word or ends with "?". */
export function readsAsQuestion(text: string): boolean {
  return QUESTION.test(text.trim());
}

export type AskMode = "search" | "ask" | "none";

/** What Enter does with this text. */
export function enterAction(text: string): AskMode {
  const t = text.trim();
  if (!t) return "none";
  return readsAsQuestion(t) ? "ask" : "search";
}

// --- Recent (per browser, per aircraft): a convenience only, so storage failures are ignored ---------------------

const RECENT_MAX = 6;
const recentKey = (aircraftId: string) => `mtl_ask_recent:${aircraftId}`;

export function readRecent(aircraftId: string, storage: Pick<Storage, "getItem"> | null = safeStorage()): string[] {
  try {
    const raw = storage?.getItem(recentKey(aircraftId));
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((s): s is string => typeof s === "string" && s.trim().length > 0).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** Puts a query first in Recent (deduplicated, case-insensitive) and returns the new list. */
export function pushRecent(aircraftId: string, text: string, storage: Pick<Storage, "getItem" | "setItem"> | null = safeStorage()): string[] {
  const t = text.trim().slice(0, 200);
  if (!t) return readRecent(aircraftId, storage);
  const next = [t, ...readRecent(aircraftId, storage).filter((s) => s.toLowerCase() !== t.toLowerCase())].slice(0, RECENT_MAX);
  try {
    storage?.setItem(recentKey(aircraftId), JSON.stringify(next));
  } catch {
    // private mode or full storage: Recent just doesn't persist
  }
  return next;
}

function safeStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The Enter path of the Ask field: words go to `search` (free), a question to `ask` (the reader, which spends the
 * allowance). Returns what it did. Kept out of the component so the "a keyword never calls the AI" rule is tested.
 */
export async function submitQuery(
  text: string,
  run: { search: (q: string) => unknown | Promise<unknown>; ask: (q: string) => unknown | Promise<unknown> },
): Promise<AskMode> {
  const mode = enterAction(text);
  if (mode === "search") await run.search(text.trim());
  else if (mode === "ask") await run.ask(text.trim());
  return mode;
}
