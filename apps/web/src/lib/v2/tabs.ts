import type { SubTab } from "@/ui/Board";

export type MaintTab = "items" | "ads" | "squawks" | "annual" | "records-check";
export type AircraftTab = "hours" | "oil" | "equipment" | "weight-balance" | "costs" | "details";

/** Maintenance sub-tabs (03 §4): Squawks and Records check carry their open counts when known. */
export function maintTabs(aircraftId: string, current: MaintTab, counts: { squawks?: number | null; findings?: number | null } = {}): SubTab[] {
  const a = `/aircraft/${aircraftId}/maintenance`;
  const tab = (key: MaintTab, label: string, count?: number | null, noun?: string): SubTab => ({
    label,
    href: `${a}/${key}`,
    current: key === current,
    ...(count ? { count, countLabel: `${count} ${noun}` } : {}),
  });
  return [
    tab("items", "Tracked items"),
    tab("ads", "ADs and SBs"),
    tab("squawks", "Squawks", counts.squawks, "open"),
    tab("annual", "Annual prep"),
    tab("records-check", "Records check", counts.findings, "to look at"),
  ];
}

/**
 * Aircraft sub-tabs (03 §4, 14 D21/D22). Editors and viewers see five: Hours and engine, Oil analysis, Equipment, W&B,
 * Details. The owner sees a sixth, Costs, between W&B and Details. Engine history is a view of Hours and engine
 * (`/hours/engine`), not a tab. Below 768 the strip ends with Documents, which has no tab of its own on the phone tab
 * bar (03 §15).
 */
export function aircraftTabs(aircraftId: string, current: AircraftTab, { isOwner = false }: { isOwner?: boolean } = {}): SubTab[] {
  const a = `/aircraft/${aircraftId}`;
  const labels: [AircraftTab, string][] = [
    ["hours", "Hours and engine"],
    ["oil", "Oil analysis"],
    ["equipment", "Equipment"],
    ["weight-balance", "W&B"],
    ...(isOwner ? ([["costs", "Costs"]] as [AircraftTab, string][]) : []),
    ["details", "Details"],
  ];
  return [
    ...labels.map(([key, label]) => ({ label, href: `${a}/${key}`, current: key === current })),
    { label: "Documents", href: `${a}/documents`, phoneOnly: true },
  ];
}

/**
 * Whether this viewer may see the Costs ledger (14 D22): the aircraft owner only. Editors, viewers and anyone without
 * access get the tab hidden and the route answers Not found.
 */
export function canSeeCosts(context: { isOwner: boolean } | null | undefined): boolean {
  return context?.isOwner === true;
}

/** The two views of Hours and engine (14 D21): the meters, and each engine's history at `/hours/engine`. */
export function hoursViews(aircraftId: string, current: "meters" | "engine"): SubTab[] {
  const a = `/aircraft/${aircraftId}/hours`;
  return [
    { label: "Meters and engine", href: a, current: current === "meters" },
    { label: "Engine history", href: `${a}/engine`, current: current === "engine" },
  ];
}
