"use server";

import { revalidatePath } from "next/cache";
import { confirmAnnual, pageEntries, saveStartHours, setItemDate, type ExtractedEntry } from "@/app/(v1)/aircraft/[id]/start/actions";

type Result = { ok: true } | { error: string };
const num = (v: FormDataEntryValue | null) => {
  const s = String(v ?? "").trim();
  return s === "" ? null : Number(s);
};

/** Meters today (W-SETUP-01). Same write as v1's guided start: one manual reading dated today. */
export async function saveMeters(aircraftId: string, fd: FormData): Promise<Result> {
  const tach = num(fd.get("tach"));
  const hobbs = num(fd.get("hobbs"));
  if (tach == null && hobbs == null) return { error: "Enter the tach, the hobbs, or both." };
  if ([tach, hobbs].some((v) => v != null && (!Number.isFinite(v) || v < 0))) return { error: "Readings are zero or more." };
  const r = await saveStartHours(aircraftId, { tach, hobbs });
  revalidatePath(`/aircraft/${aircraftId}/setup`);
  return r;
}

/**
 * A Part 91 item's last date (the annual, or transponder, pitot-static, ELT). Never moves last-done backward,
 * except when the owner changes their own typed answer ("Change", `correct=1`).
 */
export async function saveItemDate(aircraftId: string, kind: string, fd: FormData): Promise<Result> {
  const date = String(fd.get("date") ?? "");
  if (!date) return { error: "Pick a date on or before today." };
  const r = await setItemDate(aircraftId, { kind, date }, { correct: fd.get("correct") === "1" });
  revalidatePath(`/aircraft/${aircraftId}/setup`);
  return r;
}

/** Find it on a scanned page: the entries extraction produced for the page the owner just photographed. */
export async function annualPageEntries(aircraftId: string, pageId: string): Promise<ExtractedEntry[]> {
  return pageEntries(aircraftId, pageId);
}

/**
 * "That's right": the owner confirms which entry is the last annual (and its date, corrected if the reading was
 * off). Only this confirmation moves the annual; an unconfirmed AI reading never does (S-UNCONF, 04 §0.4).
 */
export async function confirmAnnualEntry(aircraftId: string, entryId: string, date: string, correct = false): Promise<Result> {
  if (!entryId) return { error: "Choose the annual entry." };
  if (!date) return { error: "Pick a date on or before today." };
  const r = await confirmAnnual(aircraftId, { entryId, date }, { correct });
  revalidatePath(`/aircraft/${aircraftId}/setup`);
  return r;
}
