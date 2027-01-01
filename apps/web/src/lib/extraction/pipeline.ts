// ===========================================================================
// Extraction pipeline — orchestrates one page end to end:
//   download image from storage → extract via Claude → write log_entry rows
//   → update the page's pipeline state.
//
// Runs under the caller's Supabase session, so row-level security applies:
// nothing here can touch an aircraft the signed-in user doesn't own. Extracted
// entries land with owner_confirmed = false and per-field confidence — the
// review UI (step 5) confirms them before they ever drive a reminder.
// ===========================================================================

import { randomUUID } from "node:crypto";
import { isReaderDeadline, runWithReaderExecution, withReaderCleanup } from "./readerExecution";
import { currentAiContext, lastAiModel } from "./aiContext";
import { promptVersion } from "./promptSafety";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { extractFromImage, extractRotatedFromImage } from "./extract";
import { recoverMixedOrientation } from "./orientation";
import { safeIsoDate } from "./date";
import {
  ENTRY_FIELDS,
  EXTRACTION_SCHEMA_VERSION,
  type ExtractedEntry,
  type FieldBox,
} from "./schema";
import { EXTRACTION_MODEL } from "./anthropic";
import { proposeEquipmentForEntries } from "./equipmentProposals";
import type { EquipmentEntryInput } from "./equipment";
import { entryText } from "./entryText";
import { classifyOtherDocument, scannedDocumentRow } from "./otherDocument";
import { getBlob } from "@/lib/storage";
import { assertImageBytes, IMAGE_MIME } from "@/lib/images/guard";
import { isRescannedEntry, signedEntriesOnScan, type ExistingEntry } from "./rescan";
import type { DupEntry } from "@/lib/duplicates";


export type PageForExtraction = {
  id: string;
  aircraft_id: string;
  logbook_id: string;
  storage_path: string;
  is_handwritten: boolean | null;
  read_lease_token?: string | null;
};

export type PipelineResult = {
  /** Every entry on the page afterwards, including ones already confirmed. */
  entryCount: number;
  /** How many of those still await review — what drives the "needs review" badge. */
  unconfirmedCount: number;
  detectedPageCount: number;
  minConfidence: number | null;
  equipmentProposed: number;
  // Set only for pages in the 'other' logbook (classified A&P documents).
  docType?: "weight_balance" | "ad_report" | "other";
  wbApplied?: boolean;
  adsCorrelated?: number;
  adsCreated?: number;
};

const clamp01 = (n: unknown): number | null =>
  typeof n === "number" && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;

/**
 * The real per-field confidence the model reported (clamped to 0..1). Any field
 * the model omitted falls back to the entry's overall score, so the review UI
 * always has a number to show and isEntryClean always has a value to test.
 */
function fieldConfidence(entry: ExtractedEntry): Record<string, number> {
  const src = entry.field_confidence ?? ({} as Record<string, number>);
  const overall = clamp01(entry.confidence) ?? 0;
  const map: Record<string, number> = {};
  for (const field of ENTRY_FIELDS) map[field] = clamp01(src[field]) ?? overall;
  return map;
}

/**
 * Per-field source boxes (fractions of the full image), dropping any that are
 * malformed. Approximate boxes are expected — this is a "look here" hint the
 * review UI crops beside each field, not a precise region.
 */
function fieldBoxes(entry: ExtractedEntry): Record<string, FieldBox | null> {
  const src = entry.field_boxes ?? ({} as Record<string, number[]>);
  const map: Record<string, FieldBox | null> = {};
  for (const field of ENTRY_FIELDS) {
    const b = src[field];
    // Model emits [x, y, w, h] fractions; [0,0,0,0] (or a zero-area box) means
    // "not located" → store null. Otherwise convert the array to a FieldBox.
    const ok =
      Array.isArray(b) &&
      b.length >= 4 &&
      b.slice(0, 4).every((v) => typeof v === "number" && Number.isFinite(v)) &&
      b[2] > 0 &&
      b[3] > 0;
    map[field] = ok ? { x: b[0], y: b[1], w: b[2], h: b[3] } : null;
  }
  return map;
}

export function extractPage(
  supabase: SupabaseClient<Database>,
  page: PageForExtraction,
): Promise<PipelineResult> {
  return runWithReaderExecution(() => extractPageWithinInvocation(supabase, page));
}

async function extractPageWithinInvocation(
  supabase: SupabaseClient<Database>,
  page: PageForExtraction,
): Promise<PipelineResult> {
  const startedAt = new Date().toISOString();
  const queuedClaim = !!page.read_lease_token;
  const token = page.read_lease_token ?? randomUUID();
  let start = supabase.from("page")
    .update({ extraction_status: "processing", queued_by: currentAiContext().userId, extraction_error: null, read_lease_token: token })
    .eq("id", page.id);
  if (queuedClaim) start = start.eq("read_lease_token", page.read_lease_token!).eq("extraction_status", "processing");
  else start = start.or(`extraction_status.neq.processing,updated_at.lt.${new Date(Date.now() - 15 * 60_000).toISOString()}`);
  const { data: started, error: startError } = await start.select("id").maybeSingle();
  if (startError) throw new Error(startError.message);
  if (!started) throw new Error("Page reading changed; discard the old result");
  page = { ...page, read_lease_token: token };
  let committed = false;

  try {
    const blob = await getBlob(page.storage_path, page.aircraft_id);
    if (!blob) {
      throw new Error(`Couldn't download page image: not found`);
    }

    // Magic-byte gate before the model or any decoder sees the bytes (SEC-04). Phones upload pages straight to
    // storage through a signed URL, so this is the first server-side look at them. A refusal fails the page.
    const mediaType = IMAGE_MIME[assertImageBytes(blob.data).format] as "image/jpeg" | "image/png" | "image/webp";
    const base64 = blob.data.toString("base64");

    // Pages captured into the 'other' logbook are A&P documents (W&B sheets /
    // AD compliance reports), not running log pages — classify + apply instead
    // of extracting log entries. Best-effort: on failure the outer catch marks
    // the page failed, exactly like the normal path.
    const { data: logbook } = await supabase
      .from("logbook")
      .select("type")
      .eq("id", page.logbook_id)
      .single();
    if (logbook?.type === "other") {
      return await extractOtherDocument(supabase, page, base64, mediaType, startedAt);
    }

    const isHandwritten = page.is_handwritten !== false;
    const first = await extractFromImage(base64, mediaType, isHandwritten);
    // A model can transcribe a sideways stamp into raw_text while silently
    // omitting it from structured entries and setting the old warning flag to
    // false. Compare transcript coverage, then read physically rotated edge
    // crops only on suspect pages. Recovery is best-effort and leaves a visible
    // warning when content remains unrepresented.
    const result = await recoverMixedOrientation(base64, first,
      (image, prompt) => extractRotatedFromImage(image, "image/jpeg", isHandwritten, prompt));

    // The model can emit calendar-invalid dates (e.g. "1987-11-31"); coerce each
    // to a Postgres-safe date up front so one bad date can't fail the whole page.
    for (const e of result.entries) e.entry_date = safeIsoDate(e.entry_date);

    // A fresh photo of an old page has a new page ID. Compare its entries with
    // the logbook before writing rows, and recognize our signed sticker by its
    // printed entry ID plus digest. The signed row itself stays immutable.
    // shortcut: scan one aircraft in memory, and PostgREST returns at most 1,000 rows, so an aircraft past
    // that compares against only part of its logbook. Date-scope or page these reads when the log below fires.
    const { data: priorRows, error: priorError } = await withReaderCleanup(() => supabase.from("log_entry")
      .select("id, page_id, logbook_id, entry_date, tach, hobbs, description, work_performed, parts, owner_confirmed, created_at, authored_digest, authored_signed_at").eq("aircraft_id", page.aircraft_id));
    if (priorError) throw new Error(`Could not check existing logbook entries: ${priorError.message}`);
    if ((priorRows ?? []).length >= 1000) console.warn("[shortcut-trigger]", { at: "lib/extraction/pipeline.ts:147", entries: priorRows!.length });
    const { data: sourcePages, error: pagesError } = await withReaderCleanup(() => supabase.from("page")
      .select("id, logbook_id").eq("aircraft_id", page.aircraft_id));
    if (pagesError) throw new Error(`Could not check source pages: ${pagesError.message}`);
    const sourceBook = new Map((sourcePages ?? []).map((source) => [source.id, source.logbook_id]));
    // Match by the physical page's book. An owner may have classified one of
    // its entries as Propeller while the combined physical book stays Engine.
    // Keep confirmed entries on this page in the comparison on re-extraction.
    const allEntries: ExistingEntry[] = (priorRows ?? []).map((e) => ({
      id: e.id, page_id: e.page_id, logbook_id: e.logbook_id,
      entry_date: e.entry_date, tach: e.tach, hobbs: e.hobbs,
      text: entryText(e), owner_confirmed: e.owner_confirmed, created_at: e.created_at,
      authored_digest: e.authored_digest ?? null, authored_signed_at: e.authored_signed_at ?? null,
    }));
    const existing = allEntries
      .filter((e) => (e.page_id !== page.id || e.owner_confirmed) &&
        (e.page_id ? sourceBook.get(e.page_id) : e.logbook_id) === page.logbook_id)
      .map((e) => ({ ...e, logbook_id: page.logbook_id }));
    const linkedSigned = signedEntriesOnScan(result.raw_text, allEntries);
    const freshEntries = result.entries.filter((e, i) => {
      const candidate: DupEntry = {
        id: `new-${i}`, page_id: page.id, logbook_id: page.logbook_id,
        entry_date: e.entry_date, tach: e.tach, hobbs: e.hobbs,
        text: entryText(e), owner_confirmed: false, created_at: "",
      };
      return !isRescannedEntry(candidate, existing, linkedSigned);
    });

      const rows = freshEntries.map((e, i) => ({
        page_id: page.id,
        logbook_id: page.logbook_id,
        aircraft_id: page.aircraft_id,
        entry_index: i,
        continues_next: e.continues_next ?? false,
        is_continuation: e.is_continuation ?? false,
        entry_date: e.entry_date,
        hobbs: e.hobbs,
        tach: e.tach,
        description: e.description,
        work_performed: e.work_performed,
        parts: e.parts,
        signature_name: e.signature_name,
        mechanic_cert_number: e.mechanic_cert_number,
        ad_refs: Array.isArray(e.ad_refs) ? e.ad_refs : [],
        sb_refs: Array.isArray(e.sb_refs) ? e.sb_refs : [],
        confidence: e.confidence,
        field_confidence: fieldConfidence(e),
        field_boxes: fieldBoxes(e),
        extraction_schema_version: EXTRACTION_SCHEMA_VERSION,
        // The model that actually answered (a BYOK OpenAI key reads with an OpenAI model), and the prompt version.
        extraction_model: lastAiModel() ?? EXTRACTION_MODEL,
        ai_prompt_version: promptVersion("extract"),
        owner_confirmed: false,
      }));
    const confidences = result.entries.map((e) => e.confidence).filter(Number.isFinite);
    const minConfidence = confidences.length ? Math.min(...confidences) : null;
    const { error: saveError } = await withReaderCleanup(() => supabase.rpc("replace_page_extraction", {
      p_page: page.id, p_started_at: startedAt, p_entries: rows,
      p_stickers: linkedSigned.map((e) => e.id),
      p_state: {
        reader_lease_token: token,
        ocr_text: result.raw_text || null, extraction_confidence: minConfidence,
        content_kinds: result.content_kinds ?? [], identity_suggestions: result.identity_suggestions ?? [],
        detected_page_count: result.detected_page_count, unread_rotated_content: result.unread_rotated_content,
      },
    }));
    if (saveError) throw new Error(`Failed to save page reading: ${saveError.message}`);
    committed = true;

    // Keep the equipment list current: propose installed/removed components from
    // this page's entries. Best-effort — never fail the extraction over it.
    let equipmentProposed = 0;
    try {
      const equipEntries: EquipmentEntryInput[] = freshEntries
        .map((e) => ({
          entry_id: page.id,
          date: e.entry_date,
          logbook: "logbook",
          text: entryText(e),
        }))
        .filter((e) => e.text.length > 0);
      equipmentProposed = await proposeEquipmentForEntries(
        supabase,
        page.aircraft_id,
        equipEntries,
        page.id,
      );
    } catch {
      // ignore — equipment proposals are a convenience, not part of extraction
    }

    // NOTE: the maintenance forecast is deliberately NOT advanced here. These
    // entries are freshly extracted and owner_confirmed = false; advancing
    // last_done/next_due from unreviewed OCR let injected/hallucinated "completed"
    // text move a compliance signal without review (M3). The forecast now only
    // advances from owner-confirmed entries via the explicit maintenance scan
    // (src/app/api/aircraft/[id]/maintenance/scan). Equipment above is safe to
    // run here because it writes PENDING proposals, not confirmed data.

    // Read the counts back rather than deriving them. Re-extraction KEEPS
    // entries a person confirmed and replaces only the unconfirmed ones, so
    // `result.entries.length` is the number of new rows, not the page's total —
    // and the caller needs both numbers to render "needs review" correctly.
    const { data: after } = await withReaderCleanup(() => supabase
      .from("log_entry")
      .select("owner_confirmed")
      .eq("page_id", page.id));
    const saved = after ?? [];

    return {
      entryCount: saved.length + linkedSigned.length,
      unconfirmedCount: saved.filter((e) => !e.owner_confirmed).length,
      detectedPageCount: result.detected_page_count,
      minConfidence,
      equipmentProposed,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Extraction failed.";
    // Deadline cancellation is deferred by the queue. Never overwrite a newer
    // read or turn an already committed extraction into a failure.
    if (!committed && (!isReaderDeadline(err) || !queuedClaim)) await withReaderCleanup(() => supabase
      .from("page")
      .update({ extraction_status: "failed", extraction_error: isReaderDeadline(err) ? "Reading timed out. Try reading this page again." : message })
      .eq("id", page.id).eq("read_lease_token", token).eq("extraction_status", "processing"));
    throw err;
  }
}

/**
 * Handle a page in the 'other' logbook: classify the printed A&P document and
 * apply it (W&B revision / AD corroboration). No log_entry rows are produced;
 * the classification + what it updated live on scanned_document, and the page's
 * transcription lands in ocr_text so full-text search still sees it. Runs inside
 * extractPage's try, so any throw here marks the page failed like a normal page.
 */
async function extractOtherDocument(
  supabase: SupabaseClient<Database>,
  page: PageForExtraction,
  base64: string,
  mediaType: "image/jpeg" | "image/png" | "image/webp",
  startedAt: string,
): Promise<PipelineResult> {
  const payload = await classifyOtherDocument(base64, mediaType);
  const { error: identityError } = await withReaderCleanup(() => supabase.rpc("replace_page_extraction", { p_page: page.id, p_started_at: startedAt, p_entries: [], p_stickers: [], p_state: {
    reader_lease_token: page.read_lease_token, scanned_document: scannedDocumentRow(page, payload),
    needs_look: payload.doc_type !== "other",
    ocr_text: payload.raw_text || null, extraction_confidence: payload.confidence, detected_page_count: 1,
    content_kinds: payload.content_kinds ?? ["reference"], identity_suggestions: payload.identity_suggestions ?? [],
  } }));
  if (identityError) throw new Error(identityError.message);

  return {
    // Classified values remain pending until explicitly confirmed beside the scan.
    entryCount: 0,
    unconfirmedCount: 0,
    detectedPageCount: 1,
    minConfidence: payload.confidence,
    equipmentProposed: 0,
    docType: payload.doc_type,
    wbApplied: false,
    adsCorrelated: 0,
    adsCreated: 0,
  };
}
