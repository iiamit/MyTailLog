"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import * as entries from "@/lib/writes/entries";
import * as documents from "@/lib/writes/documents";
import type { ReferenceLink } from "@/lib/database.types";

// An entry's attachments and external links (components/review/EntryExtras), shared by both designs' review desks.
// Thin wrappers over lib/writes (CONTRACT §4). Every board of the aircraft can show these, so the binder revalidates.

async function session(aircraftId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return user ? { supabase, ctx: { aircraftId, userId: user.id } } : null;
}

const refresh = (aircraftId: string) => revalidatePath(`/aircraft/${aircraftId}`, "layout");

/** Replace an entry's external reference links. */
export async function setEntryLinks(
  aircraftId: string,
  _pageId: string | null,
  entryId: string,
  links: ReferenceLink[],
  base: string,
): Promise<{ ok: true } | { error: string }> {
  const s = await session(aircraftId);
  if (!s) return { error: "Not signed in." };
  const r = await entries.setLinks(s.supabase, s.ctx, { entryId, links }, base);
  if (r.status !== "ok") return { error: entries.failMessage(r) };
  refresh(aircraftId);
  return { ok: true };
}

/** Attach a Vault document to a log entry, or detach it (`entryId = null`). */
export async function setDocumentEntry(aircraftId: string, documentId: string, entryId: string | null, base: string): Promise<{ error?: string }> {
  if (!base) return { error: "Reload this record before changing it." };
  const s = await session(aircraftId);
  if (!s) return { error: "Not signed in." };
  const r = await documents.setEntry(s.supabase, s.ctx, { documentId, entryId }, base);
  if (r.status !== "ok") return { error: entries.failMessage(r) };
  refresh(aircraftId);
  return {};
}
