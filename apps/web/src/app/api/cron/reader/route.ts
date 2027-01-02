import { json, cronDenied } from "@/lib/cronAuth";
import { readQueuedDocuments } from "@/lib/extraction/documentQueue";
import { readerQueuePriority, readQueuedPages } from "@/lib/extraction/queue";
import { isReaderDeadline, readerWorkAvailable, runWithReaderExecution } from "@/lib/extraction/readerExecution";

// The reader worker (09 §3.9.1, §6 "every minute"): reads queued pages and
// retries allowance waits whose time has come. Bearer CRON_SECRET, like the
// other scheduled jobs; schedule it every minute in Cloud Scheduler.
export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: Request) {
  const denied = cronDenied(req);
  if (denied) return denied;
  return runWithReaderExecution(async () => {
    const started = Date.now();
    let documents = { read: 0, failed: 0, waiting: 0 };
    let pages = { read: 0, failed: 0, retry: 0, waiting: 0 };
    let deferred = false;
    let failed = false;
    try {
      // Oldest due work gets first turn, so a slow document cannot continually
      // consume the shared deadline ahead of an older page (or vice versa).
      const first = await readerQueuePriority();
      const readDocuments = async () => { if (readerWorkAvailable()) documents = await readQueuedDocuments(90_000); else deferred = true; };
      const readPages = async () => { if (readerWorkAvailable()) pages = await readQueuedPages(140_000); else deferred = true; };
      if (first === "pages") { await readPages(); await readDocuments(); }
      else { await readDocuments(); await readPages(); }
      deferred ||= !readerWorkAvailable();
      return json({ ok: true, documents, ...pages, deferred });
    } catch (error) {
      if (isReaderDeadline(error)) {
        deferred = true;
        return json({ ok: true, documents, ...pages, deferred });
      }
      failed = true;
      return json({ error: error instanceof Error ? error.message : "Reader failed." }, 500);
    } finally {
      console.info("Reader invocation", { elapsedMs: Date.now() - started, documents, pages, deferred, failed });
    }
  });
}
