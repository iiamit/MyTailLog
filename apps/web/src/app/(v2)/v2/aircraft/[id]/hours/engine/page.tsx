import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getAircraftShellContext } from "@/lib/aircraftContext";
import { aircraftTail } from "@/lib/v2/landing";
import { aircraftTabs, hoursViews } from "@/lib/v2/tabs";
import { Board, BoardHead, ViewSwitch } from "@/ui/Board";
import { SpineFor } from "@/ui/SpineFor";
import { EngineHistoryClient } from "./EngineHistoryClient";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: `Engine history · ${await aircraftTail(id)}` };
}

/**
 * Hours and engine › Engine history (14 D21, web `/hours/engine`): each engine's installation periods with the
 * overhauls, cylinder work and compression tests recorded for it. The old `/engine-history` address redirects here.
 */
export default async function EngineHistoryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await createClient();
  const context = await getAircraftShellContext(db, id);
  if (!context) notFound();
  return (
    <Board section="aircraft">
      <BoardHead
        title="Aircraft"
        subTabs={aircraftTabs(id, "hours", { isOwner: context.isOwner })}
        actions={<ViewSwitch label="Hours and engine views" views={hoursViews(id, "engine")} />}
      />
      <SpineFor aircraftId={id} tail={context.reg} context="Engine history" />
      <EngineHistoryClient key={id} aircraftId={id} />
    </Board>
  );
}
