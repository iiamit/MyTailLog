import { adLeadCounts } from "@/lib/adCatalogData";
import { adLeadTargets } from "@/lib/adLeads";
import { createClient } from "@/lib/supabase/server";
import { AdLeadsView } from "@/ui/AdLeadsView";

/**
 * GRO-05 / product F8: "ADs that name your airframe, engine and propeller: N candidates" in setup and annual prep. Counts
 * come from the public AD catalog for the aircraft's make and model and each installed engine and propeller. Nothing is
 * shown when none of them is in the catalog's makes, or the catalog can't be read.
 */
export async function AdLeads({ aircraftId, canEdit }: { aircraftId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const [{ data: aircraft }, { data: parts }] = await Promise.all([
    supabase.from("aircraft").select("make, model").eq("id", aircraftId).maybeSingle(),
    supabase.from("component").select("component_kind, make, model, is_installed").eq("aircraft_id", aircraftId).eq("is_installed", true),
  ]);
  if (!aircraft) return null;
  const targets = adLeadTargets(aircraft, parts ?? []);
  if (targets.length === 0) return null;
  const counts = await adLeadCounts(targets);
  if (!counts) return null;
  return (
    <AdLeadsView
      counts={counts}
      findHref={canEdit ? `/aircraft/${aircraftId}/maintenance/ads/find` : null}
      equipmentHref={canEdit ? `/aircraft/${aircraftId}/equipment` : null}
    />
  );
}
