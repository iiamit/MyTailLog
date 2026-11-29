import { createClient } from "@/lib/supabase/server";
import { dueSnapshot } from "@/lib/due/load";
import { buildMapModel } from "@/lib/mapModel";
import { Spine } from "@/ui/Board";

/**
 * A Spine with its real model (WEB-10, M7): for screens that keep the Spine but load nothing else from the due
 * input. The snapshot is cached per request (lib/due/load), so a screen that also reads it pays for one load.
 */
export async function SpineFor({
  aircraftId,
  tail,
  context,
  href,
  window,
  windowDescription,
}: {
  aircraftId: string;
  tail: string;
  context: string;
  href?: string;
  window?: { from: string; to: string } | null;
  windowDescription?: string;
}) {
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  const due = user ? await dueSnapshot(aircraftId, user.id).catch(() => null) : null;
  const model = due ? buildMapModel(due.loaded.input, due.loaded.today) : null;
  return (
    <Spine
      tail={tail}
      context={context}
      href={href ?? `/aircraft/${aircraftId}/logbooks/map`}
      model={model}
      window={window}
      windowDescription={windowDescription}
    />
  );
}
