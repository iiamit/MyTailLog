import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getAircraftShellContext } from "@/lib/aircraftContext";
import { Board, BoardHead } from "@/ui/Board";
import { aircraftTabs, canSeeCosts } from "@/lib/v2/tabs";
import { CostsClient } from "./CostsClient";

/**
 * W-AIRCRAFT-06 Costs (14 D20, D22): the owner's ledger, the sixth Aircraft sub-tab. Owner only: editors and viewers
 * never see the tab, and this route answers them with Not found rather than a page that admits the ledger exists.
 * No Spine: 10 §8.1 keeps it off side workspaces (M7b).
 */
export default async function CostsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await createClient();
  const context = await getAircraftShellContext(db, id);
  if (!canSeeCosts(context)) notFound();
  return (
    <Board section="aircraft">
      <BoardHead title="Aircraft" subTabs={aircraftTabs(id, "costs", { isOwner: true })} spine={false} />
      <CostsClient key={id} aircraftId={id} />
    </Board>
  );
}
