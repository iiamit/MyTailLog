import { createHash } from "node:crypto";
import { generateAi, type AiContent } from "./ai";
import { isDate } from "@/lib/owner/validation";

export const FORM337_SCHEMA_VERSION = 1;
export const FORM337_MAX_PAGES = 50;
export type Form337Finding = {
  id: string;
  kind: "installation" | "removal" | "replacement" | "major_repair" | "major_alteration" | "reference";
  name: string;
  make: string | null;
  model: string | null;
  part_number: string | null;
  serial_number: string | null;
  date: string | null;
  evidence: { page: number; quote: string }[];
  references: string[];
  confidence: number;
};
export type Form337Form = {
  id: string;
  pages: number[];
  tail_number: string | null;
  aircraft_serial: string | null;
  unit: string | null;
  work_type: "repair" | "alteration" | "unknown";
  completion_date: string | null;
  approval_date: string | null;
  approval_status: "approved" | "rejected" | "unknown";
  amended: boolean;
  amends_date: string | null;
  summary: string;
  findings: Form337Finding[];
  warnings: string[];
};
export type Form337Analysis = {
  schema_version: 1;
  page_count: number;
  forms: Form337Form[];
  warnings: string[];
};

const string = { type: "string" };
const strings = { type: "array", items: string };
const object = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, properties, required: Object.keys(properties) });
const schema = object({
  page_count: { type: "integer" }, warnings: strings,
  forms: { type: "array", items: object({
    pages: { type: "array", items: { type: "integer" } },
    tail_number: string, aircraft_serial: string, unit: string,
    work_type: { type: "string", description: "repair, alteration or unknown" },
    completion_date: string, approval_date: string,
    approval_status: { type: "string", description: "approved, rejected or unknown" },
    amended: { type: "boolean" }, amends_date: string, summary: string, warnings: strings,
    findings: { type: "array", items: object({
      kind: { type: "string", description: "installation, removal, replacement, major_repair, major_alteration or reference" },
      name: string, make: string, model: string, part_number: string, serial_number: string,
      date: string, references: strings, confidence: { type: "number" },
      evidence: { type: "array", items: object({ page: { type: "integer" }, quote: string }) },
    }) },
  }) },
});

const prompt = `Read FAA Form 337s and their continuation sheets in this file. This is a source-backed reading for HUMAN REVIEW, never an airworthiness determination or permission to update records.
Return one form per distinct repair/alteration package, grouping its front, back and continuation sheets. There may be several forms, unrelated attachments, duplicates or amended forms with an old copy attached. Do not combine unrelated forms. For an amendment, flag amended and amends_date; do not report the attached old copy as another new installation. Include only supported source page numbers (1-based PDF page indices, not printed numbers); follow the supplied combined source-page positions when several files are provided. Identify missing pages and uncertain grouping in warnings. No Form 337 => forms=[]; do not manufacture a form from another kind of document.
Block 1 supplies aircraft identity; Block 5 identifies the repaired/altered unit. Block 4 says repair or alteration. Block 6 completion date and Block 7 return-to-service date are DISTINCT: never substitute either for the other. Block 3 FAA data approval is NOT approval for return to service. Block 7 may be approved, rejected, absent or illegible; use unknown unless explicit. A signature's apparent presence does not authenticate it.
Extract factual actions from Block 8 and its attached description: installation, removal, replacement, major_repair, major_alteration, or reference. Include a short exact supporting quote and physical source page for EVERY finding. Read names, make, model, part and serial numbers exactly; a vacuum pump or magneto is not an engine. Use an action date only when stated or unambiguously the work completion date; otherwise empty. Separate mentions/inspections from actual installations/removals. Capture stated STC, AD, ICA, AFMS and W&B references without inferring compliance, recurring intervals or an approved W&B change. A repair is not proof of an accident. An old installation is NOT proof the item remains installed today. Do not infer current equipment state or overwrite owner facts.
Use empty strings for absent/illegible values; YYYY-MM-DD only for complete stated dates. Do not guess missing day/month. Confidence is 0..1. Keep findings factual and concise; list conflicts, unreadable fields, mismatched identity and absent referenced attachments in warnings.`;

export type Form337Source = { document_id: string; data: string; mediaType: "application/pdf" | "image/jpeg" | "image/png" | "image/webp"; pageCount: number };

/** Inspect actual PDF structure before consuming AI allowance. */
export async function countForm337Pages(bytes: Uint8Array, mediaType: string): Promise<number> {
  if (mediaType !== "application/pdf") return 1;
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), stopAtErrors: true });
  try {
    const document = await task.promise;
    if (!Number.isInteger(document.numPages) || document.numPages < 1) throw new Error("No pages");
    return document.numPages;
  } catch (error) {
    if (error instanceof Error && error.name === "PasswordException") throw new Error("This PDF is password protected. Upload an unlocked copy; the original is unchanged.");
    throw new Error("This PDF could not be read. Upload a readable copy; the original is unchanged.");
  } finally { await task.destroy(); }
}

/** Sources are ordered files; evidence uses their combined 1-based page positions. */
export async function extractForm337Sources(sources: Form337Source[]): Promise<Form337Analysis> {
  const pageCount = sources.reduce((n, s) => n + s.pageCount, 0);
  if (!sources.length || sources.length > 20 || sources.some(s => !Number.isInteger(s.pageCount) || s.pageCount < 1) || pageCount > FORM337_MAX_PAGES) {
    throw new Error(`Read at most ${FORM337_MAX_PAGES} pages in one group; split larger documents first. The original files are unchanged.`);
  }
  let offset = 0;
  const content: AiContent[] = [];
  for (const source of sources) {
    content.push({ type: "text", text: `Source file ${JSON.stringify(source.document_id)}: ${source.pageCount} physical pages. Its pages occupy combined positions ${offset + 1} through ${offset + source.pageCount}. Use those combined positions in pages and evidence. Read these ordered files together; a form may continue in another source file.` });
    content.push(source.mediaType === "application/pdf" ? { type: "pdf", data: source.data } : { type: "image", mediaType: source.mediaType, data: source.data });
    offset += source.pageCount;
  }
  const result = await generateAi({ modelKind: "ocr", systemPrompt: prompt, jsonSchema: schema, maxOutputTokens: 12000, content });
  if (result.stopReason === "refusal") throw new Error("This document reading was declined. The original files are unchanged.");
  if (result.stopReason === "max_tokens") throw new Error("This document needs to be split into smaller files before reading. The original files are unchanged.");
  let parsed: unknown;
  try { parsed = JSON.parse(result.text); } catch { throw new Error("The document reader returned incomplete data. Try again; the original files are unchanged."); }
  return normalizeForm337(parsed, pageCount);
}

export async function extractForm337(data: string, mediaType: Form337Source["mediaType"]): Promise<Form337Analysis> {
  const pageCount = await countForm337Pages(Buffer.from(data, "base64"), mediaType);
  return extractForm337Sources([{ document_id: "source", data, mediaType, pageCount }]);
}

export type Form337Result = Form337Analysis & { findings: {
  id: string; kind: "equipment_install" | "equipment_remove" | "repair" | "alteration" | "reference";
  event_date: string | null; title: string; description: string;
  citations: { document_id: string; page: number; quote: string }[];
  form_id: string; finding: Form337Finding;
}[] };

/** Preserve all form/date metadata alongside the common reviewed-event contract. */
export function flattenForm337(analysis: Form337Analysis, sources: Pick<Form337Source, "document_id" | "pageCount">[]): Form337Result {
  const sourcePages = sources.flatMap(source => Array.from({ length: source.pageCount }, (_, index) => ({ document_id: source.document_id, page: index + 1 })));
  if (sourcePages.length !== analysis.page_count) throw new Error("Source page counts no longer match this document reading.");
  const kind = { installation: "equipment_install", removal: "equipment_remove", replacement: "alteration", major_repair: "repair", major_alteration: "alteration", reference: "reference" } as const;
  return { ...analysis, findings: analysis.forms.flatMap(form => form.findings.map(finding => ({
    id: finding.id, kind: kind[finding.kind], event_date: finding.date, title: finding.name,
    description: [form.summary, ...finding.evidence.map(e => e.quote)].join("\n"),
    citations: finding.evidence.map(e => ({ ...sourcePages[e.page - 1], quote: e.quote })),
    form_id: form.id, finding,
  }))) };
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const words = (value: unknown): string[] => [...new Set(list(value).map(text).filter((v): v is string => v !== null))];
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
const kinds: Form337Finding["kind"][] = ["installation", "removal", "replacement", "major_repair", "major_alteration", "reference"];

/** Never repair an invalid calendar date or invent source pages to make an answer appear complete. */
export function normalizeForm337(value: unknown, verifiedPageCount?: number): Form337Analysis {
  const input: Record<string, unknown> = { ...record(value), ...(verifiedPageCount === undefined ? {} : { page_count: verifiedPageCount }) };
  if (!Number.isInteger(input.page_count) || Number(input.page_count) < 1 || Number(input.page_count) > FORM337_MAX_PAGES || !Array.isArray(input.forms)) {
    throw new Error(`Document reading must contain valid forms and 1–${FORM337_MAX_PAGES} source pages.`);
  }
  const pageCount = Number(input.page_count);
  const warnings = words(input.warnings);
  const forms: Form337Form[] = [];
  for (const entry of input.forms) {
    const f = record(entry);
    const formWarnings = words(f.warnings);
    const validPage = (p: unknown): p is number => typeof p === "number" && Number.isInteger(p) && p >= 1 && p <= pageCount;
    const pages = [...new Set(list(f.pages).filter(validPage))].sort((a, b) => a - b);
    if (!pages.length) { warnings.push("A form with no valid source pages was omitted; check the original file."); continue; }
    if (pages.length !== list(f.pages).length) formWarnings.push("Invalid or duplicate source pages were omitted.");
    const date = (field: unknown): string | null => {
      if (!text(field)) return null;
      if (isDate(field)) return field;
      formWarnings.push(`Uncertain date retained for review only: ${text(field)}`);
      return null;
    };
    const form: Form337Form = {
      id: "", pages, tail_number: text(f.tail_number), aircraft_serial: text(f.aircraft_serial), unit: text(f.unit),
      work_type: f.work_type === "repair" || f.work_type === "alteration" ? f.work_type : "unknown",
      completion_date: date(f.completion_date), approval_date: date(f.approval_date),
      approval_status: f.approval_status === "approved" || f.approval_status === "rejected" ? f.approval_status : "unknown",
      amended: f.amended === true, amends_date: date(f.amends_date), summary: text(f.summary) ?? "Form 337 — review the source document",
      findings: [], warnings: formWarnings,
    };
    form.id = digest([pages, form.tail_number, form.aircraft_serial, form.unit, form.work_type, form.completion_date, form.approval_date, form.amended, form.amends_date]);
    const seen = new Set<string>();
    for (const item of list(f.findings)) {
      const p = record(item);
      const name = text(p.name);
      if (!name) { formWarnings.push("An unnamed finding was omitted."); continue; }
      const evidence = list(p.evidence).map(record).flatMap((e) => validPage(e.page) && pages.includes(e.page) && text(e.quote) ? [{ page: e.page, quote: text(e.quote)! }] : []);
      if (!evidence.length) { formWarnings.push(`A finding without source evidence was omitted: ${name}`); continue; }
      const kind = kinds.includes(p.kind as Form337Finding["kind"]) ? p.kind as Form337Finding["kind"] : "reference";
      if (kind !== p.kind) formWarnings.push(`An unknown action was kept as a reference: ${name}`);
      const finding: Form337Finding = {
        id: "", kind, name, make: text(p.make), model: text(p.model), part_number: text(p.part_number), serial_number: text(p.serial_number),
        date: date(p.date), evidence, references: words(p.references),
        confidence: typeof p.confidence === "number" && Number.isFinite(p.confidence) ? Math.max(0, Math.min(1, p.confidence)) : 0,
      };
      finding.id = digest([form.id, kind, name, finding.make, finding.model, finding.part_number, finding.serial_number, finding.date, [...evidence].sort((a, b) => a.page - b.page || a.quote.localeCompare(b.quote))]);
      if (!seen.has(finding.id)) { seen.add(finding.id); form.findings.push(finding); }
    }
    form.warnings = [...new Set(formWarnings)];
    forms.push(form);
  }
  return { schema_version: FORM337_SCHEMA_VERSION, page_count: pageCount, forms, warnings: [...new Set(warnings)] };
}
