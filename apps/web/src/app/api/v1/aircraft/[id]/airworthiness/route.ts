import { guard, logAccess, apiError, ApiError } from "@/lib/oauth/resource";
import { createServiceClient } from "@/lib/supabase/service";
import { getCurrentMeters } from "@/lib/aircraftHours";
import { loadDueInput } from "@/lib/due/load";
import { AIRWORTHY_DEPRECATION_HEADERS, airworthinessBody } from "@/lib/oauth/v1Status";

// GET /api/v1/aircraft/{id}/airworthiness — AD/inspection status, next-due, and
// current hours for ONE granted aircraft. Requires airworthiness:read + a grant.
//
// Due dates, hours limits, urgency and the summary come from the due engine
// (computeStatus, 09 §3) through the v1 adapter, the same result v2 Status and
// the reminders show (M3). `summary.airworthy` is deprecated (Deprecation header,
// no Sunset yet) and kept with its old meaning; read `summary.nothing_overdue`.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SCOPE = "airworthiness:read";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await params;
    const caller = await guard(request, id, SCOPE); // 401/403/404 as appropriate

    const svc = createServiceClient();
    // The owner's rows and time zone (the grant is the owner's consent; the service client skips RLS).
    const loaded = await loadDueInput(svc, id, caller.accountId);
    if (!loaded) throw new ApiError(404, "not_found", "Aircraft not found.");
    const ac = loaded.input.aircraft;
    // Current meters are the reading reconciler's (hobbsTach): tach may be projected from hobbs,
    // flagged `estimated`. Urgency below is the engine's, on recorded readings only (09 §3.1).
    const { tach, hobbs } = await getCurrentMeters(svc, id, {
      hobbs: ac.enrollment_hobbs ?? null,
      tach: ac.enrollment_tach ?? null,
      airframe: ac.enrollment_airframe ?? null,
      date: ac.enrollment_date ?? null,
    });
    const body = airworthinessBody({ aircraftId: id, input: loaded.input, today: loaded.today, tach, hobbs });

    await logAccess(caller, id, SCOPE, `/api/v1/aircraft/${id}/airworthiness`);
    return Response.json(body, { headers: AIRWORTHY_DEPRECATION_HEADERS });
  } catch (e) {
    return apiError(e);
  }
}
