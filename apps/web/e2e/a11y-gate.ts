// The accessibility gate's rules (TST-05, 11 §13), kept free of Playwright so node:test can check them.
// v2-a11y.spec.ts runs axe on every new-design route in three schemes and fails on any serious or
// critical violation that a11y-baseline.json does not list. The baseline holds violations that predate
// the gate, each with a reason and an owning backlog item; it may only shrink.

export type Scheme = "light" | "dark" | "forced";
export const SCHEMES: Scheme[] = ["light", "dark", "forced"];

/** axe impacts that fail the gate. Moderate and minor are reported, not gated. */
export const GATED_IMPACTS = new Set(["serious", "critical"]);

/** WCAG 2.2 A and AA rule sets (11 §1 targets AA everywhere). */
export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/**
 * One failing element. `target` is axe's selector for it; `within` lists the baseline regions
 * (CSS selectors from `BaselineEntry.within`) that contain it, worked out in the page.
 */
export type Finding = { route: string; scheme: Scheme; rule: string; impact: string; help: string; target: string; within: string[] };

/**
 * A known violation: a route, a scheme ("*" for all), an axe rule id and, optionally, `within`: a CSS
 * selector for the region the failing elements sit in (the shared rail, the source mat, one scroll box).
 * With `within`, only elements inside that region are covered, so a new element elsewhere on the same
 * route with the same rule still fails. Route "*" is allowed only with `within`: a shared region that
 * appears on every screen.
 */
export type BaselineEntry = { route: string; scheme: Scheme | "*"; rule: string; within?: string; reason: string };

type AxeViolation = { id: string; impact?: string | null; help: string; nodes: { target: unknown[] }[] };

/** axe's selector for a node, as one string (a frame or shadow path joins with a space). */
export const targetOf = (node: { target: unknown[] }) => node.target.map(String).join(" ");

/** The distinct `within` regions the baseline names; the spec checks each failing element against them. */
export const regionsOf = (baseline: BaselineEntry[]) => [...new Set(baseline.flatMap((e) => (e.within ? [e.within] : [])))];

/** One finding per failing element. `within` maps an element's target to the regions that contain it. */
export function findingsFrom(route: string, scheme: Scheme, violations: AxeViolation[], within: Record<string, string[]> = {}): Finding[] {
  return violations.flatMap((v) =>
    v.nodes.map((n) => {
      const target = targetOf(n);
      return { route, scheme, rule: v.id, impact: v.impact ?? "unknown", help: v.help, target, within: within[target] ?? [] };
    }),
  );
}

const covers = (e: BaselineEntry, f: Finding) =>
  (e.route === "*" || e.route === f.route) &&
  (e.scheme === "*" || e.scheme === f.scheme) &&
  e.rule === f.rule &&
  (e.within == null || f.within.includes(e.within));

export function validateBaseline(entries: BaselineEntry[]): BaselineEntry[] {
  for (const e of entries) {
    if (e.route == null || !e.scheme || !e.rule || !e.reason || e.reason.trim().length < 10) {
      throw new Error(`a11y baseline entry needs route, scheme, rule and a reason: ${JSON.stringify(e)}`);
    }
    if (e.scheme !== "*" && !SCHEMES.includes(e.scheme)) throw new Error(`Unknown scheme in a11y baseline: ${e.scheme}`);
    if (e.route === "*" && !e.within) {
      throw new Error(`An a11y baseline entry for every route ("*") must name the shared region it covers (within): ${JSON.stringify(e)}`);
    }
  }
  return entries;
}

export const baselineLabel = (e: BaselineEntry) => `${e.scheme} /${e.route} ${e.rule}${e.within ? ` within ${e.within}` : ""}`;

/**
 * Splits findings into blocking (gated impact, not in the baseline), baselined and informational.
 * `stale` lists entries that matched nothing, but only those this one scheme can decide: an entry for
 * exactly `scheme`. An entry for every scheme ("*") is stale only when no scheme used it; staleAcross
 * decides that over the findings of all three runs.
 */
export function gate(findings: Finding[], baseline: BaselineEntry[], scheme?: Scheme) {
  const blocking: Finding[] = [];
  const baselined: Finding[] = [];
  const informational: Finding[] = [];
  const used = new Set<BaselineEntry>();
  for (const f of findings) {
    if (!GATED_IMPACTS.has(f.impact)) {
      informational.push(f);
      continue;
    }
    const entry = baseline.find((e) => covers(e, f));
    if (entry) {
      used.add(entry);
      baselined.push(f);
    } else blocking.push(f);
  }
  const stale = baseline.filter((e) => !used.has(e) && (scheme == null || e.scheme === scheme));
  return { blocking, baselined, informational, stale, used };
}

/**
 * Entries no scheme used, given the findings of the scheme runs in `ran`. An entry is judged only when
 * every scheme it applies to ran, so a partial run (one scheme crashed) never calls a live entry stale.
 */
export function staleAcross(baseline: BaselineEntry[], findings: Finding[], ran: Scheme[]): BaselineEntry[] {
  const { used } = gate(findings, baseline);
  const applies = (e: BaselineEntry) => (e.scheme === "*" ? SCHEMES : [e.scheme]);
  return baseline.filter((e) => !used.has(e) && applies(e).every((s) => ran.includes(s)));
}

export function describe(findings: Finding[]): string {
  return findings.map((f) => `${f.scheme} /${f.route} ${f.impact} ${f.rule}: ${f.help}\n    ${f.target}`).join("\n");
}
