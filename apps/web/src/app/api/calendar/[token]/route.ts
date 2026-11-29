import { createServiceClient } from "@/lib/supabase/service";
import { serveFeed } from "@/lib/calendarFeed";
import { ipHashOf, visitorOf } from "@/lib/recordRoom";
import { loadDueInput } from "@/lib/due/load";
import { computeStatus } from "@/lib/due/engine";

// GET /api/calendar/<token>.ics: the private calendar feed of one aircraft's due items (M12.1). No account:
// the token is the only key, so lib/calendarFeed.ts is the boundary and every read here is scoped to the
// aircraft the token's own row names. Never cached; unknown, revoked and orphaned tokens get one 404.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HOUR = 3_600_000;

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const visitor = visitorOf(req.headers);
  const svc = createServiceClient();
  return serveFeed(token, ipHashOf(visitor.ip) ?? "unknown", {
    async findByHash(hash) {
      const { data } = await svc.from("calendar_feed")
        .select("id, aircraft_id, created_by, token_hash, revoked_at").eq("token_hash", hash).maybeSingle();
      return data ?? null;
    },
    async loadAircraft(aircraftId) {
      const { data: aircraft } = await svc.from("aircraft").select("tail_number, owner_id").eq("id", aircraftId).maybeSingle();
      if (!aircraft) return null;
      // The owner's time zone decides "today", as on their Status screen.
      const loaded = await loadDueInput(svc, aircraftId, aircraft.owner_id);
      if (!loaded) return null;
      return { tail: aircraft.tail_number, ownerId: aircraft.owner_id, items: computeStatus(loaded.input, loaded.today).items };
    },
    async touch(feedId) {
      // At most one write an hour per feed, however often a calendar polls.
      const before = new Date(Date.now() - HOUR).toISOString();
      await svc.from("calendar_feed").update({ last_fetched_at: new Date().toISOString() })
        .eq("id", feedId).or(`last_fetched_at.is.null,last_fetched_at.lt.${before}`);
    },
  });
}
