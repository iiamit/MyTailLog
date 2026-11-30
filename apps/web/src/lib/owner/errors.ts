// Client-safe errors for the owner workspace API. Kept free of server-only
// imports so library code (load.ts, inbox.ts) can throw them too.

type DbErrorLike = { message?: string | null; code?: string | null } | null | undefined;

const RETRY = "This changed since you loaded it. Reload and try again.";
const INVALID = "Some of the details aren't valid. Check them and try again.";
const FALLBACK = "Could not complete that request.";

/** Fixed, client-safe text for a Postgres / PostgREST error code. Never the database's own text. */
function fixedMessage(code: string | undefined): string {
  if (!code) return FALLBACK;
  if (code === "23505") return "That record already exists.";
  if (code === "23503") return "That refers to a record that no longer exists.";
  if (code === "23502" || code === "23514" || code.startsWith("22")) return INVALID;
  if (code === "42501" || code === "PGRST301" || code === "PGRST302") return "You don't have access to that.";
  if (code === "40001" || code === "40P01" || code === "55P03") return RETRY;
  return FALLBACK;
}

// Postgres / PostgREST phrasing that must never reach a client verbatim.
const INTERNAL_TEXT =
  /violates|duplicate key|relation "|column "|constraint "|syntax error|permission denied|null value in column|invalid input (syntax|value)|does not exist|PGRST|JWT|pg_|schema "|row-level security|could not serialize|deadlock|Key \(/i;

/** True when a message reads like database internals rather than text we wrote for people. */
export function looksInternal(message: string): boolean {
  return INTERNAL_TEXT.test(message);
}

/**
 * A database error turned into a client-safe one. `message` is fixed text chosen
 * by SQLSTATE; the database's own text stays in `detail` for server logs only.
 * A `P0001` raise from our own functions keeps its authored message unless it
 * reads like internals.
 */
export class OwnerDbError extends Error {
  readonly code: string | undefined;
  readonly detail: string;
  constructor(error: DbErrorLike) {
    const code = error?.code ?? undefined;
    const raw = error?.message ?? "";
    const authored = code === "P0001" && raw && raw.length <= 200 && !looksInternal(raw);
    super(authored ? raw : fixedMessage(code));
    this.name = "OwnerDbError";
    this.code = code;
    this.detail = raw;
  }
}

/** Wrap a Supabase error for `throw` or `ownerError`, so its text never reaches the client. */
export const dbError = (error: DbErrorLike) => new OwnerDbError(error);

/** The text a client may see for `error`. */
export function ownerErrorMessage(error: unknown): string {
  if (error instanceof OwnerDbError) return error.message;
  if (error instanceof Error) return looksInternal(error.message) ? FALLBACK : error.message;
  return FALLBACK;
}

