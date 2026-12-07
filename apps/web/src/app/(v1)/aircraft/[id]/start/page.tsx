import Link from "next/link";
import { FirstPageGuide } from "@/ui/FirstPageGuide";
import { loadFirstPageGuide } from "@/lib/loadFirstPageGuide";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getAircraftRole, canEditRole } from "@/lib/access";
import { getCurrentMeters } from "@/lib/aircraftHours";
import { sortStatusItems } from "@/lib/status";
import { v1StatusFor } from "@/lib/due/v1Server";
import { dueText } from "@/lib/compliance";
import { DEFAULT_SEED_KINDS, STANDARD_ITEMS } from "@/lib/maintenance";
import { startProgress } from "@/lib/startProgress";
import { StartClient, type StatusRow } from "./StartClient";

export const metadata = { title: "Get started — MyTailLog" };

// First value comes from a reviewed page; manual status setup stays optional.
// Progress is derived from saved records, so returning here resumes the next action.
export default async function StartPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: aircraft } = await supabase.from("aircraft").select("*").eq("id", id).single();
  if (!aircraft) notFound();
  const role = await getAircraftRole(supabase, id, aircraft.owner_id);
  if (!canEditRole(role)) redirect(`/aircraft/${id}`);

  const [{ data: logbooks }, { data: items }, { count: readings }, firstPage] = await Promise.all([
    supabase.from("logbook").select("id, type").eq("aircraft_id", id),
    supabase.from("maintenance_item").select("*").eq("aircraft_id", id),
    supabase.from("hours_reading").select("id", { count: "exact", head: true }).eq("aircraft_id", id),
    loadFirstPageGuide(supabase, id, false),
  ]);

  const progress = startProgress(aircraft, readings ?? 0, items ?? []);
  const step = !progress.hours ? 1 : !progress.annual ? 2 : 3;

  const { tach, hobbs } = await getCurrentMeters(supabase, id, {
    hobbs: aircraft.enrollment_hobbs,
    tach: aircraft.enrollment_tach,
    airframe: aircraft.enrollment_airframe,
    date: aircraft.enrollment_date,
  });
  // Status from the due engine (M3); the ADs are not part of guided setup.
  const status = sortStatusItems(((await v1StatusFor(id))?.items ?? []).filter((x) => x.source === "maintenance"));
  const rows: StatusRow[] = DEFAULT_SEED_KINDS.map((kind) => {
    const s = status.find((x) => x.kind === kind && x.lastDoneDate);
    const label = STANDARD_ITEMS.find((x) => x.kind === kind)?.label ?? kind;
    return s
      ? { kind, label: s.label, urgency: s.urgency, due: dueText(s.nextDueDate, s.nextDueForItem, s.currentForItem) ?? "not scheduled", known: true }
      : { kind, label, urgency: "none", due: "", known: false };
  });

  return (
    <main className="mx-auto max-w-3xl px-6 py-8">
      <header className="mb-6">
        <h1 className="font-display text-[27px] font-semibold leading-tight">Get started with {aircraft.tail_number}</h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-dim">
          Add your aircraft, photograph one maintenance page, and review your first entry. The rest can come later.{" "}
          <Link href={`/aircraft/${id}`} className="text-accent hover:opacity-80">Skip for now</Link>
        </p>
      </header>
      <FirstPageGuide guide={firstPage} legacy />
      <details className="mt-6">
        <summary className="min-h-12 cursor-pointer py-3 font-semibold">Optional: enter hours and inspection dates manually</summary>
        <p className="mb-4 text-sm text-dim">These help with forecasts. Current hours are not required to read a page.</p>
        <StartClient
          aircraftId={id}
          tail={aircraft.tail_number}
          step={step}
          airframeLogbookId={logbooks?.find((l) => l.type === "airframe")?.id ?? null}
          tach={tach.tach}
          hobbs={hobbs.hobbs}
          rows={rows}
        />
      </details>
    </main>
  );
}
