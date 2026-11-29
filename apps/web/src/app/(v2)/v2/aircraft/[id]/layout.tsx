import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getAircraftShellContext } from "@/lib/aircraftContext";
import { loadRailCounts, railTabs } from "@/lib/v2/rail";
import { Rail, type RailAircraft } from "@/ui/Rail";
import { AddButton, PhoneHeader, PhoneTabBar } from "@/ui/PhoneShell";
import { AircraftShellProvider } from "@/ui/AircraftShell";
import { LogFlightDialog } from "@/ui/LogFlightDialog";
import { shortName } from "@/ui/HangarShell";

/**
 * The binder for one aircraft: cover rail on the left, the open section's board on the right (03 §2). Below 768 the
 * rail gives way to the phone shell (03 §15): PhoneHeader above the board, PhoneTabBar under it, AddButton over it.
 */
export default async function V2AircraftLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();
  const context = await getAircraftShellContext(supabase, id);
  if (!context) notFound();

  const { data: auth } = await supabase.auth.getUser();
  const email = auth.user?.email?.toLowerCase() ?? "";
  const [counts, { data: fleet }, { data: shares }] = await Promise.all([
    loadRailCounts(supabase, context, auth.user?.id ?? null),
    supabase.from("aircraft").select("id, tail_number, make, model, owner_id").order("tail_number"),
    email ? supabase.from("aircraft_share").select("aircraft_id, role").eq("invited_email", email) : Promise.resolve({ data: [] }),
  ]);
  const shareRole = new Map((shares ?? []).map((s) => [s.aircraft_id, s.role]));
  const { data: profile } = auth.user
    ? await supabase.from("profile").select("full_name, is_admin").eq("id", auth.user.id).maybeSingle()
    : { data: null };

  const tabs = railTabs(id, counts, context.isOwner);
  const role = context.isOwner ? "" : context.canEdit ? " · Editor" : " · Viewer";
  const plateLine = `${context.type}${context.demo ? " · Demo" : ""}${role}`;
  const aircraft: RailAircraft[] = (fleet ?? []).map((a) => ({
    id: a.id,
    tail: a.tail_number,
    model: [a.make, a.model].filter(Boolean).join(" "),
    role: a.owner_id === auth.user?.id ? "owner" : shareRole.get(a.id) === "editor" ? "editor" : "viewer",
  }));

  const userShortName = shortName(profile?.full_name, auth.user?.email);

  return (
    <AircraftShellProvider value={{ id, tail: context.reg }}>
      <div className="flex h-dvh max-md:flex-col">
        <Rail
          aircraftId={id}
          tail={context.reg}
          plateLine={plateLine}
          tabs={tabs}
          aircraft={aircraft}
          canEdit={context.canEdit}
          userShortName={userShortName}
          isAdmin={Boolean(profile?.is_admin)}
        />
        <PhoneHeader
          aircraftId={id}
          tail={context.reg}
          plateLine={plateLine}
          aircraft={aircraft}
          userShortName={userShortName}
          isAdmin={Boolean(profile?.is_admin)}
        />
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-phone-add={context.canEdit ? "" : undefined}>
          {children}
          {context.canEdit && <AddButton aircraftId={id} tail={context.reg} />}
          {context.canEdit && <LogFlightDialog aircraftId={id} tail={context.reg} />}
        </div>
        <PhoneTabBar tabs={tabs} />
      </div>
    </AircraftShellProvider>
  );
}
