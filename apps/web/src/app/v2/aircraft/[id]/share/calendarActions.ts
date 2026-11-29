"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { feedUrl, isFeedToken } from "@/lib/calendarFeed";

// Calendar feed writes (M12.1). Owner only: rotate_calendar_feed and revoke_calendar_feed (0150) check
// aircraft.owner_id themselves. The database makes the token (so nobody can register one of their own choosing)
// and hands it back once; it leaves the server once, in this action's result. Only its hash is stored.

export type FeedState = { url: string; webcal: string } | { error: string } | { off: true } | null;

const failed = (message: string | undefined) =>
  /owner/i.test(message ?? "") ? "Only the owner can manage the calendar link." : /20 calendar links/.test(message ?? "") ? message! : "That didn't save. Try again.";

/** The Share hub form: op=make (a new feed, revoking the live one) or op=off. */
export async function changeCalendarFeed(aircraftId: string, _prev: FeedState, form: FormData): Promise<FeedState> {
  return form.get("op") === "off" ? turnOffCalendarFeed(aircraftId) : makeCalendarFeed(aircraftId);
}

/** Make the feed, or a new one in place of the live one (the old URL stops working). */
async function makeCalendarFeed(aircraftId: string): Promise<FeedState> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Please sign in again." };
  const { data, error } = await supabase.rpc("rotate_calendar_feed", { p_aircraft: aircraftId });
  if (error) return { error: failed(error.message) };
  const token = data?.token;
  if (!token || !isFeedToken(token)) return { error: failed(undefined) };
  revalidatePath(`/aircraft/${aircraftId}/share`);
  return { url: feedUrl(token), webcal: feedUrl(token, { webcal: true }) };
}

/** Turn the feed off. Calendars that subscribed stop updating. */
async function turnOffCalendarFeed(aircraftId: string): Promise<FeedState> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Please sign in again." };
  const { error } = await supabase.rpc("revoke_calendar_feed", { p_aircraft: aircraftId });
  if (error) return { error: failed(error.message) };
  revalidatePath(`/aircraft/${aircraftId}/share`);
  return { off: true };
}
