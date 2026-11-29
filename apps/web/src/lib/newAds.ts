// ===========================================================================
// "A new AD may apply" (M12.2): when the AD catalog first stores an AD that names an owner's airframe, engine
// or propeller model, the daily digest and the inbox carry one line, worded as a lead. Opt-in
// (preferences.alerts.new_ads, off by default). Matching is the /ads pages' own: the make slug from the
// title, and the model or a base series it belongs to (lib/faa/adCatalog.ts seriesKeys). A listing by name
// is not an applicability check (12 §11), so the line never says the AD applies.
// Pure; the daily cron reads the rows and sends. Relative imports only: tests load this file outside Next.
// ===========================================================================

import { CATALOG_MAKES, normalizeModel, seriesKeys } from "./faa/adCatalog";
import { adNumbersMatch, cleanAdNumber } from "./faa/adNumber";

/** How far back the daily job looks for newly stored ADs. Each AD is sent once (reminder_log), so overlap is harmless. */
export const NEW_AD_WINDOW_DAYS = 8;
/** The weekly backfill re-reads old rules; an AD effective long before the catalog first saw it is not news. */
const STALE_EFFECTIVE_DAYS = 60;
const DAY = 86_400_000;

export type CatalogAd = { ad_number: string; title: string; effective_date: string | null; makes: string[]; models: string[]; first_seen_at: string };
export type ModelTarget = { role: "airframe" | "engine" | "propeller"; make: string; makeName: string; model: string; keys: string[] };
export type NewAdLead = { adNumber: string; title: string; target: ModelTarget; itemKey: string };

/** The catalog make slug for a make as an owner typed it ("Cessna", "Lycoming", "Teledyne Continental"), or null. */
export function catalogMake(make: string | null | undefined): { slug: string; name: string } | null {
  if (!make?.trim()) return null;
  const words = make.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const m = CATALOG_MAKES.find((x) => x.slug !== "textron" && (x.pattern.test(make) || words.includes(x.slug)));
  return m ? { slug: m.slug, name: m.name } : null;
}

type ComponentRow = { component_kind?: string | null; category?: string | null; make: string | null; model: string | null; is_installed: boolean };

/** What an aircraft's models are: the airframe, and each installed engine and propeller with a make and model. */
export function aircraftTargets(aircraft: { make: string | null; model: string | null }, components: ComponentRow[] = []): ModelTarget[] {
  const out: ModelTarget[] = [];
  const add = (role: ModelTarget["role"], make: string | null, model: string | null) => {
    const m = catalogMake(make);
    const key = model ? normalizeModel(model) : "";
    if (!m || key.length < 2) return;
    if (out.some((t) => t.make === m.slug && t.keys[0] === key)) return;
    out.push({ role, make: m.slug, makeName: m.name, model: model!.trim(), keys: seriesKeys(key) });
  };
  add("airframe", aircraft.make, aircraft.model);
  for (const c of components) {
    if (!c.is_installed) continue;
    const kind = (c.component_kind ?? c.category ?? "").toLowerCase();
    if (kind === "engine") add("engine", c.make, c.model);
    else if (kind === "propeller" || kind === "prop") add("propeller", c.make, c.model);
  }
  return out;
}

/** True when the catalog first stored `ad` within the window and it is not an old rule re-read. */
export function isNewAd(ad: Pick<CatalogAd, "first_seen_at" | "effective_date">, now: Date): boolean {
  const seen = Date.parse(ad.first_seen_at);
  if (!Number.isFinite(seen) || seen > now.getTime() || now.getTime() - seen > NEW_AD_WINDOW_DAYS * DAY) return false;
  if (!ad.effective_date) return true;
  return Date.parse(`${ad.effective_date}T00:00:00Z`) >= seen - STALE_EFFECTIVE_DAYS * DAY;
}

/**
 * The new ADs that name one of this aircraft's models, one lead per AD, newest-stored first. ADs the aircraft
 * already lists (`tracked`, its AD references) and leads already sent (`sentKeys`, reminder_log item keys) are left out.
 */
export function newAdLeads(
  ads: CatalogAd[],
  targets: ModelTarget[],
  o: { now: Date; tracked?: string[]; sentKeys?: Set<string> },
): NewAdLead[] {
  const tracked = (o.tracked ?? []).map(cleanAdNumber);
  const out: NewAdLead[] = [];
  const sorted = [...ads].sort((x, y) => (x.first_seen_at < y.first_seen_at ? 1 : x.first_seen_at > y.first_seen_at ? -1 : 0));
  for (const ad of sorted) {
    if (!isNewAd(ad, o.now)) continue;
    const itemKey = `newad:${ad.ad_number}`;
    if (o.sentKeys?.has(itemKey) || tracked.some((t) => adNumbersMatch(t, ad.ad_number))) continue;
    const target = targets.find((t) => ad.makes.includes(t.make) && ad.models.some((m) => t.keys.includes(m)));
    if (target && !out.some((l) => l.adNumber === ad.ad_number)) out.push({ adNumber: ad.ad_number, title: ad.title, target, itemKey });
  }
  return out;
}

/** The one line: "AD 2026-13-06 names the Lycoming O-320-D2J (engine). It may apply to N734DM: check it." */
export function newAdLine(lead: NewAdLead, tail: string): string {
  const role = lead.target.role === "airframe" ? "" : ` (${lead.target.role})`;
  return `AD ${lead.adNumber} names the ${lead.target.makeName} ${lead.target.model}${role}. It may apply to ${tail}: check it.`;
}

/** The inbox notification for one aircraft's new-AD leads. */
export function composeNewAds(a: { id: string; tail: string }, leads: NewAdLead[]) {
  const n = leads.length;
  const shown = leads.slice(0, 3).map((l) => newAdLine(l, a.tail)).join(" ");
  return {
    kind: "new_ad",
    title: n === 1 ? `${a.tail}: a new AD may apply` : `${a.tail}: ${n} new ADs may apply`,
    body: `${shown}${n > 3 ? ` And ${n - 3} more.` : ""} AD applicability is for you and your mechanic to determine.`,
    deepLink: `mytaillog://aircraft/${a.id}/maint/ads`,
    actions: [] as { id: string; label: string }[],
    payload: { adNumbers: leads.map((l) => l.adNumber) },
  };
}
