import { AsyncLocalStorage } from "node:async_hooks";

// One clock for the entire reader invocation, including both queues and cleanup.
export const READER_ADMISSION_MS = 230_000;
export const READER_UPSTREAM_MS = 250_000;
export const READER_CLEANUP_MS = 270_000;
export const READER_REQUEST_SECONDS = 300;
export const READER_SCHEDULER_SECONDS = 330;

export class ReaderDeadlineError extends Error {
  // PostgREST must recognize this as cancellation instead of retrying it as a
  // network error: its own request signal predates readerFetch's shared signal.
  readonly code = "ABORT_ERR";
  constructor() { super("Reader invocation deadline reached"); this.name = "ReaderDeadlineError"; }
}

type Execution = { startedAt: number; deadline: number; signal: AbortSignal; cleanup: boolean };
const execution = new AsyncLocalStorage<Execution>();
export const currentReaderExecution = () => execution.getStore();
export const readerRemainingMs = () => Math.max(0, (execution.getStore()?.deadline ?? Infinity) - Date.now());
export const readerWorkAvailable = () => {
  const ctx = execution.getStore();
  return !ctx || (!ctx.cleanup && !ctx.signal.aborted && Date.now() < ctx.startedAt + READER_ADMISSION_MS);
};
export function isReaderDeadline(error: unknown): boolean {
  // Follow standard transport wrappers, but never classify an unrelated
  // persistence error merely because the invocation clock has expired.
  const pending = [error];
  for (let i = 0; i < pending.length && i < 8; i++) {
    const value = pending[i];
    if (value instanceof ReaderDeadlineError) return true;
    if (value && typeof value === "object") {
      const wrapped = value as { cause?: unknown; reason?: unknown };
      pending.push(wrapped.cause, wrapped.reason);
    }
  }
  return false;
}

async function runUntil<T>(ctx: Omit<Execution, "signal">, fn: () => PromiseLike<T> | T): Promise<T> {
  const controller = new AbortController();
  const remaining = Math.max(0, ctx.deadline - Date.now());
  const timer = setTimeout(() => controller.abort(new ReaderDeadlineError()), remaining);
  timer.unref();
  if (!remaining) controller.abort(new ReaderDeadlineError());
  // Assimilate lazy PostgREST builders inside the context; awaiting them after
  // run returns would execute their fetch with the outer, already aborted signal.
  try { return await execution.run({ ...ctx, signal: controller.signal }, async () => await fn()); }
  finally { clearTimeout(timer); }
}

export function runWithReaderExecution<T>(fn: () => PromiseLike<T> | T): Promise<T> {
  if (execution.getStore()) return Promise.resolve(fn());
  const startedAt = Date.now();
  return runUntil({ startedAt, deadline: startedAt + READER_UPSTREAM_MS, cleanup: false }, fn);
}

/** Persist already completed work/release claims after upstream cancellation, never beyond the original cleanup deadline. */
export function withReaderCleanup<T>(fn: () => PromiseLike<T> | T): Promise<T> {
  const ctx = execution.getStore();
  if (!ctx || ctx.cleanup) return Promise.resolve(fn());
  return runUntil({ startedAt: ctx.startedAt, deadline: ctx.startedAt + READER_CLEANUP_MS, cleanup: true }, fn);
}

/** Resolved at request time, so cached Supabase clients still inherit the correct invocation's signal. */
export const readerFetch: typeof fetch = (input, init) => {
  const ctx = execution.getStore();
  if (!ctx) return fetch(input, init);
  const supplied = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const signal = supplied ? AbortSignal.any([supplied, ctx.signal]) : ctx.signal;
  signal.throwIfAborted();
  return fetch(input, { ...init, signal });
};
