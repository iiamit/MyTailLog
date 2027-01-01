import { isReaderDeadline, readerWorkAvailable, runWithReaderExecution, withReaderCleanup } from "./readerExecution";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Page } from "@/lib/database.types";
import { createServiceClient } from "@/lib/supabase/service";
import { withJobLease } from "@/lib/jobLease";
import { extractPage } from "./pipeline";
import { configureImageWorker } from "@/lib/images/guard";
import { prepareAi, reserveAiCall, releaseAiReservation, runWithAiContext, logAiUsage } from "./aiContext";
import { pageReadSummary, MAX_READ_ATTEMPTS, type EntryForLook } from "./queueRules";
import { readingDonePush } from "@/lib/pushPayload";
import { sendReadingProgress } from "./readingProgress";

// ===========================================================================
// The server reading queue (09 §3.9.1). Pages uploaded into the queue are read
// here — no open tab or phone needed — by the same extractPage the extract
// route uses. A worker run claims pages atomically (claim_reading_pages, 0086),
// charges each to the uploader's rolling-24-hour allowance, parks the page as
// `waiting_allowance` with a retry time when that is spent, retries a failed
// read once, then closes the scan batch with one notification.
// Triggered by /api/cron/reader every minute. Not kicked from upload requests:
// a read can outlive the request, and a killed read waits 15 minutes for reclaim.
// ===========================================================================

type Svc = SupabaseClient<Database>;
const DAY_MS = 24 * 60 * 60 * 1000;
/** 09 §3.9.1: at most 4 pages read at once per user. shortcut: the cap is per worker run (so per user too); a fleet of uploaders shares it. */
const CONCURRENCY = 4;
const PARK_WHEN_UNCONFIGURED_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// The worker
// ---------------------------------------------------------------------------

/** When the payer's oldest call in the window ages out (09 §3.9.1 retry_after). */
async function nextFreeAt(svc: Svc, userId: string): Promise<string> {
  const { data } = await svc.from("ai_usage").select("created_at").eq("user_id", userId)
    .gt("created_at", new Date(Date.now() - DAY_MS).toISOString()).order("created_at", { ascending: true }).limit(1);
  const oldest = data?.[0]?.created_at ? Date.parse(data[0].created_at) : Date.now();
  return new Date(Math.max(oldest + DAY_MS, Date.now() + 60_000)).toISOString();
}

async function payerOf(svc: Svc, page: Page): Promise<string | null> {
  if (page.queued_by) return page.queued_by;
  if (page.batch_id) {
    const { data } = await svc.from("scan_batch").select("created_by").eq("id", page.batch_id).maybeSingle();
    if (data?.created_by) return data.created_by;
  }
  const { data } = await svc.from("aircraft").select("owner_id").eq("id", page.aircraft_id).maybeSingle();
  return data?.owner_id ?? null;
}

/** Generation changes are benign no-ops; actual database failures must be visible. */
async function updateClaim(svc: Svc, page: Page, patch: Partial<Page>, statuses: Page["extraction_status"][] = ["processing"]) {
  const { error } = await withReaderCleanup(() => svc.from("page").update(patch)
    .eq("id", page.id).eq("read_lease_token", page.read_lease_token!).in("extraction_status", statuses));
  if (error) throw new Error(`Could not save reader state: ${error.message}`);
}

/** Not an attempt: the page waits for allowance (or for AI to be configured) and keeps its tries. */
async function park(svc: Svc, page: Page, readAfter: string) {
  await updateClaim(svc, page, { extraction_status: "waiting_allowance", read_after: readAfter, read_attempts: Math.max(0, page.read_attempts - 1) });
}

type Outcome = "read" | "failed" | "retry" | "waiting";

async function readOne(svc: Svc, page: Page): Promise<Outcome> {
  if (!page.read_lease_token) throw new Error("The reader claim is missing its generation.");
  if (page.read_attempts > MAX_READ_ATTEMPTS) {
    // Claimed again after a worker died mid-read, twice. Stop retrying.
    await updateClaim(svc, page, { extraction_status: "failed", extraction_error: "Reading this page stopped before it finished. Try reading it again." });
    return "failed";
  }
  let reservation: string | null = null;
  let callStarted = false;
  try {
    const payer = await payerOf(svc, page);
    if (!payer) {
      await updateClaim(svc, page, { extraction_status: "failed", extraction_error: "No one to read this page for." });
      return "failed";
    }
    const gate = await prepareAi(svc, payer);
    if ("error" in gate) {
      await park(svc, page, gate.status === 429 ? await nextFreeAt(svc, payer) : new Date(Date.now() + PARK_WHEN_UNCONFIGURED_MS).toISOString());
      return "waiting";
    }
    reservation = await reserveAiCall(payer, gate.ownKey, gate.provider);
    if (!reservation) {
      await park(svc, page, await nextFreeAt(svc, payer));
      return "waiting";
    }
    callStarted = true;
    await runWithAiContext(
      { userId: payer, provider: gate.provider, apiKey: gate.apiKey, onUsage: (u) => logAiUsage(payer, "extract", u, gate.ownKey) },
      () => extractPage(svc, page),
    );
    const [{ data: entries }, { data: after }, { data: pendingDoc }] = await withReaderCleanup(() => Promise.all([
      svc.from("log_entry").select("entry_date, tach, hobbs, is_continuation, field_confidence").eq("page_id", page.id),
      svc.from("page").select("unread_rotated_content").eq("id", page.id).maybeSingle(),
      svc.from("scanned_document").select("id").eq("page_id", page.id).eq("applied", false).in("doc_type", ["ad_report", "weight_balance"]).maybeSingle(),
    ]));
    const summary = pageReadSummary((entries ?? []) as EntryForLook[], after?.unread_rotated_content === true);
    await updateClaim(svc, page, { ...summary, needs_look: summary.needs_look || !!pendingDoc }, ["extracted"]);
    return "read";
  } catch (error) {
    if (isReaderDeadline(error)) {
      // A provider may already have accepted this call: keep the attempt and
      // wait before retrying. Never overwrite a completed or newer extraction.
      const attempts = Math.max(0, page.read_attempts - (callStarted ? 0 : 1));
      await updateClaim(svc, page, {
        extraction_status: attempts < MAX_READ_ATTEMPTS ? "waiting_allowance" : "failed",
        read_after: new Date(Date.now() + 5 * 60_000).toISOString(), read_attempts: attempts,
        extraction_error: attempts < MAX_READ_ATTEMPTS ? null : "Reading timed out twice. Try reading this page again.",
      });
      return attempts < MAX_READ_ATTEMPTS ? "waiting" : "failed";
    }
    // Keep the bounded retry, but never let one failing page spin through the
    // same invocation (or pay for a second call immediately).
    if (page.read_attempts < MAX_READ_ATTEMPTS) {
      await updateClaim(svc, page, { extraction_status: "waiting_allowance",
        read_after: new Date(Date.now() + 5 * 60_000).toISOString(),
      }, ["failed", "processing"]);
      return "retry";
    }
    await updateClaim(svc, page, { extraction_status: "failed",
      extraction_error: "Reading this page stopped before it finished. Try reading it again.",
    });
    return "failed";
  } finally {
    await withReaderCleanup(() => releaseAiReservation(reservation));
  }
}

/** Close a batch whose pages are all read or failed: once, with one notification (09 §3.9.1, 14 D7). */
export async function completeBatch(svc: Svc, batchId: string): Promise<boolean> {
  return await withJobLease(svc, `reading-notice:${batchId}`, async () => {
    const { data: completed, error } = await svc.rpc("begin_reading_batch_notice", { p_batch_id: batchId });
    if (error) throw new Error(`begin_reading_batch_notice: ${error.message}`);
    if (!completed) return false;
    const { data: batch, error: readError } = await svc.from("scan_batch")
      .select("aircraft_id, created_by, completed_at, notified_at").eq("id", batchId).maybeSingle();
    if (readError) throw readError;
    if (!batch?.completed_at || batch.notified_at) return completed;
    if (batch.created_by) {
      const { data: notice, error: noticeError } = await svc.from("notification").select("title, body, deep_link, payload")
        .eq("user_id", batch.created_by).eq("kind", "reading_done").contains("payload", { batchId }).limit(1).maybeSingle();
      if (noticeError) throw noticeError;
      if (!notice) throw new Error("Reading finished without its inbox message.");
      const { data: devices, error: devicesError } = await svc.from("device_token").select("*").eq("user_id", batch.created_by);
      if (devicesError) throw devicesError;
      if (devices?.length) {
        const { sendToDevices } = await import("@/app/api/push/devices");
        const needsLook = Number((notice.payload as { needsLook?: unknown } | null)?.needsLook ?? 0) || 0;
        const result = await sendToDevices(devices, readingDonePush({
          title: notice.title, body: notice.body, deepLink: notice.deep_link, batchId, aircraftId: batch.aircraft_id, needsLook,
        }));
        if (result.dead.length) {
          const { error } = await svc.from("device_token").delete().in("token", result.dead);
          if (error) throw error;
        }
        if (result.sent === 0 && devices.length > result.dead.length) throw new Error(result.error ?? "Reading notification push was not accepted.");
      }
    }
    const { error: stampError } = await svc.from("scan_batch").update({ notified_at: new Date().toISOString(), notice_retry_at: null }).eq("id", batchId);
    if (stampError) throw stampError;
    return completed;
  }) ?? false;
}

/** Resume batches even when the last page finished in a process that died before completion. */
async function recoverBatchNotices(svc: Svc, deadline: number): Promise<void> {
  let after: string | undefined;
  for (;;) {
    // Filter in PostgreSQL: unfinished uploads and parked pages need no notice attempt.
    const { data, error } = await svc.rpc("ready_reading_batch_notices", { p_after: after ?? null });
    if (error) throw error;
    for (const batch of data ?? []) {
      if (Date.now() >= deadline || !readerWorkAvailable()) return;
      try { await completeBatch(svc, batch.id); }
      catch (error) { console.error("Reading notice will retry", { batchId: batch.id, error: error instanceof Error ? error.name : "unknown" }); }
    }
    if (!data || data.length < 100) break;
    after = data[data.length - 1].id;
  }
}

/**
 * One worker run: claim, read, repeat until the queue is empty or the time
 * budget is spent. Safe to run concurrently (claims skip locked rows).
 */
export function readQueuedPages(budgetMs = 240_000): Promise<Record<Outcome, number>> {
  return runWithReaderExecution(() => readPages(budgetMs));
}

async function readPages(budgetMs: number): Promise<Record<Outcome, number>> {
  const svc = createServiceClient();
  const started = Date.now();
  // CONCURRENCY pages are read in parallel, but their image work is serialized and single-threaded (SEC-04):
  // one oversized page can't multiply into four concurrent libvips decodes.
  configureImageWorker();
  await recoverBatchNotices(svc, started + budgetMs);
  const tally: Record<Outcome, number> = { read: 0, failed: 0, retry: 0, waiting: 0 };
  while (Date.now() - started < budgetMs && readerWorkAvailable()) {
    const { data: claimed, error } = await svc.rpc("claim_reading_pages", { p_limit: CONCURRENCY, p_fenced: true });
    if (error) throw new Error(`claim_reading_pages: ${error.message}`);
    if (!claimed?.length) break;
    const settled = await Promise.allSettled(claimed.map((p) => readOne(svc, p)));
    const outcomes = settled.map((result) => result.status === "fulfilled" ? result.value : "retry" as const);
    outcomes.forEach((o) => tally[o]++);
    const batches = new Set(claimed.filter((p, i) => p.batch_id && (outcomes[i] === "read" || outcomes[i] === "failed")).map((p) => p.batch_id!));
    for (const b of batches) {
      try { await completeBatch(svc, b); }
      catch (error) { console.error("Reading notice will retry", { batchId: b, error: error instanceof Error ? error.name : "unknown" }); }
    }
    // Batches still being read: their progress, after completion so a finished batch sends only its done push.
    const touched = new Set(claimed.filter((p) => p.batch_id).map((p) => p.batch_id!));
    for (const b of touched) {
      try { await sendReadingProgress(svc, b); }
      catch (error) { console.error("Reading progress push failed", { batchId: b, error: error instanceof Error ? error.name : "unknown" }); }
    }
    // Wait for every sibling before surfacing persistence failure, so the shared
    // deadline remains active until all claims have settled.
    const failure = settled.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }
  return tally;
}

/** Oldest due queue gets the first turn; neither queue permanently owns the first phase. */
export async function readerQueuePriority(): Promise<"pages" | "documents"> {
  const { data, error } = await createServiceClient().rpc("reader_queue_priority");
  if (error) throw new Error(`reader_queue_priority: ${error.message}`);
  return data === "pages" ? "pages" : "documents";
}
