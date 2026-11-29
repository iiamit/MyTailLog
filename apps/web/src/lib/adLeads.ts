// GRO-05: the public AD pages as a way in. Make and model carry from an AD page through sign-up into Add an aircraft;
// setup and annual prep then count the catalog ADs that name the airframe, engine and propeller, worded as leads for
// the owner's A&P (C-AD-03), never as applicability.
import { CATALOG_MAKES, adModelPath, normalizeModel, type CatalogMake } from "@/lib/faa/adCatalog";

// ------------------------------------------------------------- the hand-off

export type AircraftPrefill = { make: string; model: string };

const PREFILL_TEXT = /^[A-Za-z0-9][A-Za-z0-9 .\-/]{0,39}$/;
const one = (v: string | string[] | null | undefined) => (Array.isArray(v) ? v[0] : v ?? "").trim();

/** Make and model from Add an aircraft's query string, or null. Short plain text only: it fills two form fields. */
export function aircraftPrefill(params: { make?: string | string[] | null; model?: string | string[] | null }): AircraftPrefill | null {
  const make = one(params.make);
  const model = one(params.model);
  if (!PREFILL_TEXT.test(make) || !PREFILL_TEXT.test(model)) return null;
  return { make, model };
}

/** Add an aircraft, pre-filled with an AD page's make and model. */
export const addAircraftHref = (make: string, model: string) => `/aircraft/new?${new URLSearchParams({ make, model })}`;

/**
 * The AD page's "Track these for your aircraft": a signed-in owner goes straight to Add an aircraft; anyone else
 * creates an account first and lands there (login's `next`), with the page as the first-touch source.
 */
export function adPageTrackHref(make: string, model: string, signedIn: boolean): string {
  const next = addAircraftHref(make, model);
  return signedIn ? next : `/login?${new URLSearchParams({ mode: "create", ref: "ad-page", next })}`;
}

// ------------------------------------------------------- related AD pages

/** On an airframe's AD page: the engine and propeller makers' lists, where their ADs are filed. */
export function relatedMakers(make: CatalogMake): CatalogMake[] {
  return make.kind === "airframe" ? CATALOG_MAKES.filter((m) => m.kind !== "airframe") : [];
}

// ------------------------------------------------------------ the leads step

export type LeadTarget = { role: "airframe" | "engine" | "propeller"; makeSlug: string; key: string; label: string; href: string };

/** The catalog make a registry or equipment make names ("TEXTRON LYCOMING" → Lycoming), or undefined. */
export function catalogMakeFor(text: string | null | undefined): CatalogMake | undefined {
  const t = text?.trim();
  if (!t) return undefined;
  const words = t.toLowerCase().split(/\W+/);
  return CATALOG_MAKES.find((m) => m.slug !== "textron" && (m.pattern.test(t) || words.includes(m.slug)));
}

type Part = { component_kind?: string | null; make: string | null; model: string | null; is_installed?: boolean | null };

/**
 * What the catalog can be asked about for this aircraft: the airframe's make and model, and each installed engine and
 * propeller with a make and model on record. A make the catalog doesn't list, or a role that doesn't match the maker
 * (a Lycoming "propeller"), is left out rather than guessed.
 */
export function adLeadTargets(aircraft: { make: string | null; model: string | null }, parts: Part[]): LeadTarget[] {
  const out: LeadTarget[] = [];
  const add = (role: LeadTarget["role"], makeText: string | null, model: string | null) => {
    const make = catalogMakeFor(makeText);
    const key = normalizeModel(model ?? "");
    if (!make || make.kind !== role || key.length < 2) return;
    if (out.some((t) => t.makeSlug === make.slug && t.key === key)) return;
    out.push({ role, makeSlug: make.slug, key, label: `${make.name} ${model!.trim()}`, href: adModelPath(make.slug, key) });
  };
  add("airframe", aircraft.make, aircraft.model);
  for (const p of parts) {
    if (p.is_installed === false) continue;
    if (p.component_kind === "engine" || p.component_kind === "propeller") add(p.component_kind, p.make, p.model);
  }
  return out;
}

/** Distinct ADs across the targets' lists (an AD naming both the airframe and its engine is one candidate). */
export function countLeads(lists: { ad_number: string }[][]): number {
  return new Set(lists.flat().map((a) => a.ad_number)).size;
}

type Role = LeadTarget["role"];
const ROLES: Role[] = ["airframe", "engine", "propeller"];
const roleList = (roles: Role[]) =>
  roles.length <= 1 ? roles.join("") : `${roles.slice(0, -1).join(", ")} and ${roles[roles.length - 1]}`;

/**
 * The leads line, in 12 §3 words: candidates and leads, never "applies". It names only the parts it counted, so a
 * count taken before the engine and propeller are on record doesn't read as if their ADs were checked.
 */
export function leadsSentence(n: number, counted: Role[] = ROLES): string {
  const roles = ROLES.filter((r) => counted.includes(r));
  return `ADs that name your ${roleList(roles.length ? roles : ["airframe"])}: ${n} candidate${n === 1 ? "" : "s"}.`;
}

/** What the count left out, as a next step ("Add the engine and propeller under Equipment…"), or null. */
export function leadsMissing(counted: Role[]): string | null {
  const missing = (["engine", "propeller"] as Role[]).filter((r) => !counted.includes(r));
  if (missing.length === 0) return null;
  const them = missing.length === 1 ? "its" : "their";
  return `Add the ${roleList(missing)} under Equipment, with make and model, to include ${them} ADs.`;
}
