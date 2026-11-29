"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { claimPendingTransfer } from "@/lib/pendingTransfer";

export type ClaimState = { error?: string } | null;

/**
 * "Accept {tail}": a POST, never a GET, so a mail scanner or link preview that opens the URL can't claim it. The
 * claim function checks the signed-in email, the expiry and that the link is still open; ownership moves there.
 */
export async function acceptTransfer(token: string): Promise<ClaimState> {
  const supabase = await createClient();
  const r = await claimPendingTransfer(supabase, token);
  if ("error" in r) return { error: r.error };
  revalidatePath("/dashboard");
  revalidatePath("/hangar");
  redirect(`/aircraft/${r.aircraftId}`);
}
