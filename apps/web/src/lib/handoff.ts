// GRO-14: hand-off around three audiences (For my IA, For a buyer, For my insurer or someone else). Each preset makes
// a record-room link (the include_* flags below), a printable PDF and an evidence ZIP, all from the existing
// generators: the annual packet for the IA, the pre-buy dossier for a buyer, the maintenance summary for an insurer.
// Client-safe (no server imports): the Share hub's create form reads the room presets from here too.
import type { DocumentType } from "./database.types";
import type { PacketEvidence } from "./annualPacket";
import { PACKET_MAX_FILES } from "./annualPacketLimits";

export type HandoffAudience = "ia" | "buyer" | "insurer";
/** The record room's audiences: the three presets plus "other", which keeps old `?audience=other` links working. */
export type RoomAudience = HandoffAudience | "other";
export const HANDOFF_AUDIENCES: readonly HandoffAudience[] = ["ia", "buyer", "insurer"];

export type RoomPreset = {
  window: "line_ahead" | "whole_life" | "last_5_years";
  summary: boolean;
  dossier: boolean;
  scans: boolean;
  squawks: boolean;
  /** Every logbook ticked. */
  books: boolean;
  /** "annual" (14 days after the annual is due), or a number of days. */
  ends: "annual" | "14" | "30";
};

/** What the create form ticks for each audience (08 §3.16). The owner can still change any of it. */
export const ROOM_PRESETS: Record<RoomAudience, RoomPreset> = {
  ia: { window: "line_ahead", summary: true, dossier: false, scans: true, squawks: true, books: true, ends: "annual" },
  buyer: { window: "whole_life", summary: true, dossier: true, scans: false, squawks: false, books: true, ends: "30" },
  insurer: { window: "last_5_years", summary: true, dossier: false, scans: false, squawks: false, books: false, ends: "14" },
  other: { window: "whole_life", summary: true, dossier: false, scans: false, squawks: false, books: false, ends: "30" },
};

/** Documents an insurer usually asks for. */
export const INSURER_DOC_TYPES: ReadonlySet<DocumentType> = new Set<DocumentType>(["registration", "airworthiness_cert", "weight_balance", "insurance"]);
/**
 * Documents a buyer's link and ZIP leave out: the owner's insurance policy holds personal and premium details a buyer
 * doesn't need, and the direct ZIP has no pick step. The owner can still tick one on the link's form.
 */
export const BUYER_SKIPPED_DOC_TYPES: ReadonlySet<DocumentType> = new Set<DocumentType>(["insurance"]);

/** Whether a document of [type] is ticked by default for [audience] (link) and goes into its evidence ZIP. */
export function documentInPreset(audience: RoomAudience, type: DocumentType | null | undefined): boolean {
  if (audience === "buyer") return !type || !BUYER_SKIPPED_DOC_TYPES.has(type);
  if (audience === "insurer") return !!type && INSURER_DOC_TYPES.has(type);
  return false;
}

export type Handoff = {
  audience: HandoffAudience;
  /** The card's title on the Share hub. */
  title: string;
  /** What the link shows by default, in one line. */
  line: string;
  pdf: { label: string; href: string; detail: string };
  zip: { label: string; href: string; detail: string; /** true: a file download; false: a page where the owner picks files. */ direct: boolean };
};

/** The three hand-offs for one aircraft, in the order the hub shows them. */
export function handoffs(aircraftId: string, nBooks: number): Handoff[] {
  const api = `/api/aircraft/${aircraftId}`;
  const books = `all ${nBooks} ${nBooks === 1 ? "logbook" : "logbooks"}`;
  return [
    {
      audience: "ia",
      title: "For my IA",
      line: `Annual checklist, summary, ${books} with scans · opens on the line ahead to the annual · open until the annual`,
      pdf: { label: "Annual packet PDF", href: `${api}/annual-packet?format=pdf`, detail: "Due list, meters, serials and ADs for the inspection" },
      zip: {
        label: "Annual packet with evidence",
        href: `/aircraft/${aircraftId}/maintenance/annual/packet`,
        detail: "Pick the scans and documents to put in the ZIP",
        direct: false,
      },
    },
    {
      audience: "buyer",
      title: "For a buyer",
      line: "Pre-buy dossier, confirmed entries, documents except insurance · opens on the whole-life map · 30 days",
      pdf: { label: "Pre-buy dossier PDF", href: `${api}/dossier`, detail: "Ownership, history, ADs and gaps on US Letter" },
      zip: { label: "Evidence ZIP", href: `${api}/handoff?audience=buyer`, detail: "The dossier PDF and every document on file except insurance policies", direct: true },
    },
    {
      audience: "insurer",
      title: "For my insurer or someone else",
      line: "Maintenance summary, registration, airworthiness, W&B and insurance · opens on the last five years · 14 days",
      pdf: { label: "Maintenance summary PDF", href: `${api}/summary`, detail: "Status, due items and recent work on one page" },
      zip: {
        label: "Evidence ZIP",
        href: `${api}/handoff?audience=insurer`,
        detail: "The summary PDF with registration, airworthiness, W&B and insurance documents",
        direct: true,
      },
    },
  ];
}

/**
 * How a direct hand-off builds its summary (the insurer's PDF and every hand-off README): open squawks only when the
 * preset's link would show them, and never who reported them.
 */
export function handoffSummaryOptions(audience: Exclude<HandoffAudience, "ia">): { includeSquawks: boolean; includeReporters: false } {
  return { includeSquawks: ROOM_PRESETS[audience].squawks, includeReporters: false };
}

export function isHandoffAudience(v: unknown): v is HandoffAudience {
  return typeof v === "string" && (HANDOFF_AUDIENCES as readonly string[]).includes(v);
}

/**
 * The evidence a preset's direct ZIP carries: available documents only (scans are picked on the annual packet page,
 * where the owner chooses them; a whole logbook's scans would pass the download limit). At most PACKET_MAX_FILES,
 * oldest-first by the manifest order; the rest are counted so the ZIP's index can say what was left out.
 */
export function presetEvidence(
  audience: HandoffAudience,
  evidence: PacketEvidence[],
): { chosen: PacketEvidence[]; omitted: number; unavailable: number } {
  if (audience === "ia") return { chosen: [], omitted: 0, unavailable: 0 };
  const wanted = evidence.filter((e) => e.kind === "document" && documentInPreset(audience, e.docType ?? null));
  const available = wanted.filter((e) => e.available);
  return {
    chosen: available.slice(0, PACKET_MAX_FILES),
    omitted: Math.max(0, available.length - PACKET_MAX_FILES),
    unavailable: wanted.length - available.length,
  };
}

/** The ZIP's file names: the PDF at the root and the download itself, both named for the tail. */
export function handoffFiles(audience: HandoffAudience, tail: string): { pdf: string; zip: string } {
  const safe = tail.replace(/[^\w-]/g, "_");
  const pdf = audience === "buyer" ? "pre-buy-dossier.pdf" : audience === "insurer" ? "maintenance-summary.pdf" : "annual-summary.pdf";
  const zip = `${safe}-${audience === "buyer" ? "buyer" : audience === "insurer" ? "insurer" : "annual"}-evidence.zip`;
  return { pdf, zip };
}

const WHO: Record<Exclude<HandoffAudience, "ia">, string> = { buyer: "a buyer", insurer: "an insurer" };

/**
 * The lines above the records text in the ZIP's README: who it is for, what the PDF is, and what was left out and
 * why, so the recipient never takes a short ZIP for the whole record.
 */
export function handoffPreface(
  audience: Exclude<HandoffAudience, "ia">,
  tail: string,
  n: { included: number; omitted: number; unavailable: number },
): string[] {
  const files = handoffFiles(audience, tail);
  const doc = (k: number) => `${k} ${k === 1 ? "document" : "documents"}`;
  const lines = [
    `${tail}: records for ${WHO[audience]}, prepared by the owner in MyTailLog.`,
    `${files.pdf} is the ${audience === "buyer" ? "pre-buy dossier" : "maintenance summary"}. ${
      n.included ? `${doc(n.included)} ${n.included === 1 ? "is" : "are"} in documents/.` : "No documents are included."
    }`,
  ];
  if (n.omitted) lines.push(`${doc(n.omitted)} left out to keep this download under its size and file limits. Ask the owner for ${n.omitted === 1 ? "it" : "them"}.`);
  if (n.unavailable) lines.push(`${doc(n.unavailable)} on file without a stored copy, so not included.`);
  if (audience === "insurer") lines.push("Logbook pages are not included. Ask the owner for a record room link to see them.");
  return lines;
}
