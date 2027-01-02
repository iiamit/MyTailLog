import { isReaderDeadline, readerWorkAvailable, runWithReaderExecution, withReaderCleanup } from "./readerExecution";
import { createHash } from "node:crypto";
import type { DocumentAnalysis } from "@/lib/database.types";
import { createServiceClient } from "@/lib/supabase/service";
import { getBlob } from "@/lib/storage";
import { withJobLease } from "@/lib/jobLease";
import { isInlineMime, sniffMime } from "@/lib/userFile";
import { prepareAi, reserveAiCall, releaseAiReservation, runWithAiContext, logAiUsage, lastAiModel } from "./aiContext";
import { extractForm337Sources, countForm337Pages, flattenForm337, FORM337_SCHEMA_VERSION, type Form337Source } from "./form337";

const MAX_BYTES = 25 * 1024 * 1024;
export const DOCUMENT_PROMPT_VERSION = `form337@${FORM337_SCHEMA_VERSION}`;

/** The service worker rechecks the requester's current edit rights before spending or publishing a read. */
async function stillEditor(svc: ReturnType<typeof createServiceClient>, aircraftId: string, userId: string) {
  const [{ data: aircraft }, { data: auth }] = await Promise.all([
    svc.from("aircraft").select("owner_id").eq("id", aircraftId).maybeSingle(),
    svc.auth.admin.getUserById(userId),
  ]);
  if (!aircraft || !auth.user) return false;
  if (aircraft.owner_id === userId) return true;
  const email = auth.user.email?.toLowerCase();
  if (!email) return false;
  const { data, error } = await svc.from("aircraft_share").select("invited_email").eq("aircraft_id", aircraftId).eq("role", "editor");
  return !error && !!data?.some((share) => share.invited_email.toLowerCase() === email);
}

/** A stale revision is a safe no-op; a failed database write is not. */
async function updateClaim(svc: ReturnType<typeof createServiceClient>, job: DocumentAnalysis, lease: string, patch: Partial<DocumentAnalysis>) {
  const { error } = await withReaderCleanup(() => svc.from("document_analysis").update(patch)
    .eq("id", job.id).eq("revision", job.revision).eq("lease_token", lease).eq("state", "processing"));
  if (error) throw new Error(`Could not save document reader state: ${error.message}`);
}

/** Shared cron and post-response worker; database leases fence off stale results after cancel/reread. */
export async function readQueuedDocuments(budgetMs = 90_000, onlyId?: string) {
  const svc = createServiceClient();
  // shortcut: one document reader at a time; partition leases if sustained queue latency justifies more workers.
  return runWithReaderExecution(async () =>
    await withJobLease(svc, "document-reader", () => readDocuments(svc, budgetMs, onlyId))
      ?? { read: 0, failed: 0, waiting: 0 });
}

async function readDocuments(svc: ReturnType<typeof createServiceClient>, budgetMs: number, onlyId?: string) {
  const deadline = Date.now() + budgetMs;
  let query = svc.from("document_analysis").select("*").in("state", ["queued", "processing"])
    .order("created_at").limit(onlyId ? 1 : 3);
  // A fresh job can be ahead of the app clock; the claim RPC checks due times and leases using database time.
  if (onlyId) query = query.eq("id", onlyId);
  else query = query.lte("next_try_at", new Date().toISOString()).or(`state.eq.queued,processing_until.lt.${new Date().toISOString()}`);
  const { data: jobs, error } = await query;
  if (error) throw new Error("Document reading queue could not be loaded.");
  const tally = { read: 0, failed: 0, waiting: 0 };
  for (const job of jobs ?? []) {
    if (Date.now() >= deadline || !readerWorkAvailable()) break;
    const { data: claim, error: claimError } = await svc.rpc("claim_document_analysis", { p_id: job.id, p_revision: job.revision });
    if (claimError) throw new Error("Document reading could not claim its next job.");
    if (!claim || typeof claim !== "object" || Array.isArray(claim)) continue;
    const lease = (claim as { lease_token?: string }).lease_token;
    if (!lease) continue;
    let reservation: string | null = null;
    try {
      if (!await stillEditor(svc, job.aircraft_id, job.created_by ?? "")) throw new Error("Edit access changed. An aircraft editor can start a new read.");
      const gate = await prepareAi(svc, job.created_by!);
      if ("error" in gate) {
        // A budget/configuration wait is not a failed read and does not loop through paid retries.
        await updateClaim(svc, job, lease, { state: "queued", attempts: Math.max(0, job.attempts), lease_token: null, processing_until: null,
          next_try_at: new Date(Date.now() + 60 * 60_000).toISOString(), error: gate.error });
        tally.waiting++;
        continue;
      }
      const { data: docs, error: docsError } = await svc.from("document").select("id,storage_path,mime_type,size_bytes,aircraft_id")
        .in("id", job.source_document_ids).eq("aircraft_id", job.aircraft_id);
      if (docsError || docs?.length !== job.source_document_ids.length) throw new Error("A source document is no longer available. The originals have not been changed.");
      const sources: Form337Source[] = [];
      let totalBytes = 0;
      const hash = createHash("sha256").update(DOCUMENT_PROMPT_VERSION);
      for (const id of job.source_document_ids) {
        const doc = docs.find((d) => d.id === id)!;
        if (!doc.storage_path || (doc.size_bytes ?? 0) > MAX_BYTES) throw new Error("Read documents in groups of 25 MB or less.");
        const blob = await getBlob(doc.storage_path, job.aircraft_id);
        if (!blob) throw new Error("A source file could not be opened. Try reading it again.");
        totalBytes += blob.data.length;
        if (totalBytes > MAX_BYTES) throw new Error("Read documents in groups of 25 MB or less. Original files remain available.");
        const mediaType = sniffMime(blob.data);
        if (!isInlineMime(mediaType)) throw new Error("This reader supports PDF, JPEG, PNG and WebP documents.");
        const pageCount = await countForm337Pages(blob.data, mediaType);
        sources.push({ document_id: id, data: blob.data.toString("base64"), mediaType, pageCount });
        hash.update(id).update(blob.data);
      }
      const sourceHash = hash.digest("hex");
      reservation = await reserveAiCall(job.created_by!, gate.ownKey, gate.provider);
      if (!reservation) {
        await updateClaim(svc, job, lease, { state: "queued", attempts: Math.max(0, job.attempts), lease_token: null, processing_until: null,
          next_try_at: new Date(Date.now() + 60 * 60_000).toISOString(), error: "Reading is waiting for AI allowance. You can retry later." });
        tally.waiting++;
        continue;
      }
      let model: string | null = null;
      const result = await runWithAiContext({ userId: job.created_by!, provider: gate.provider, apiKey: gate.apiKey,
        onUsage: (usage) => logAiUsage(job.created_by!, "form337", usage, gate.ownKey) }, async () => {
        const analysis = await extractForm337Sources(sources);
        model = lastAiModel();
        const source_pages = sources.flatMap((s) => Array.from({ length: s.pageCount }, (_, page) => ({ document_id: s.document_id, page: page + 1 })));
        return { ...analysis, source_pages, findings: flattenForm337(analysis, sources).findings };
      });
      const { data: completed, error: completeError } = await withReaderCleanup(async () => {
        if (!await stillEditor(svc, job.aircraft_id, job.created_by ?? "")) throw new Error("Edit access changed while reading. Results were not published.");
        return await svc.rpc("complete_document_analysis", { p_id: job.id, p_revision: job.revision,
          p_lease: lease, p_result: result, p_source_hash: sourceHash, p_ai_model: model, p_ai_prompt_version: DOCUMENT_PROMPT_VERSION });
      });
      if (completeError) throw new Error("Could not save this read. Try again; the original documents are unchanged.");
      if (completed) tally.read++;
    } catch (error) {
      if (isReaderDeadline(error)) {
        const exhausted = (job.attempts ?? 0) + 1 >= 3;
        // Preserve the paid attempt and source files; a deadline is not evidence
        // of an unreadable PDF. Retry later, with the existing bounded cap.
        await updateClaim(svc, job, lease, {
          state: exhausted ? "failed" : "queued", lease_token: null, processing_until: null,
          next_try_at: new Date(Date.now() + 5 * 60_000).toISOString(),
          error: exhausted ? "Reading timed out repeatedly. Try reading this document again." : null,
        });
        if (exhausted) tally.failed++; else tally.waiting++;
        continue;
      }
      // Detailed provider responses can contain document text; store an actionable message, never raw response bodies.
      const raw = error instanceof Error ? error.message : "";
      const message = /^(Read documents|Read at most \d+ pages|This PDF is password protected|This PDF could not be read|This document needs to be split|This document reading was declined|This reader|A source|Edit access|Could not save|PDF|Document|No Form|Form 337|The document)/.test(raw)
        ? raw.slice(0, 500) : "This document could not be read. Try again, or upload a clearer PDF or image. Original files are unchanged.";
      const { error: failed } = await withReaderCleanup(() => svc.rpc("complete_document_analysis", { p_id: job.id, p_revision: job.revision, p_lease: lease, p_error: message }));
      if (failed) throw new Error("Could not record a document reading failure.");
      tally.failed++;
    } finally {
      await withReaderCleanup(() => releaseAiReservation(reservation));
    }
  }
  return tally;
}
