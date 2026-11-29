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

export type Finding = { route: string; scheme: Scheme; rule: string; impact: string; help: string; targets: string[] };

/** A known violation: a route ("*" for every route), a scheme ("*" for all) and an axe rule id. */
export type BaselineEntry = { route: string; scheme: Scheme | "*"; rule: string; reason: string };

type AxeViolation = { id: string; impact?: string | null; help: string; nodes: { target: unknown[] }[] };

export function findingsFrom(route: string, scheme: Scheme, violations: AxeViolation[]): Finding[] {
  return violations.map((v) => ({
    route, scheme, rule: v.id, impact: v.impact ?? "unknown", help: v.help,
    targets: v.nodes.slice(0, 5).map((n) => n.target.map(String).join(" ")),
  }));
}

const covers = (e: BaselineEntry, f: Finding) =>
  (e.route === "*" || e.route === f.route) && (e.scheme === "*" || e.scheme === f.scheme) && e.rule === f.rule;

export function validateBaseline(entries: BaselineEntry[]): BaselineEntry[] {
  for (const e of entries) {
    if (!e.route || !e.scheme || !e.rule || !e.reason || e.reason.trim().length < 10) {
      throw new Error(`a11y baseline entry needs route, scheme, rule and a reason: ${JSON.stringify(e)}`);
    }
    if (e.scheme !== "*" && !SCHEMES.includes(e.scheme)) throw new Error(`Unknown scheme in a11y baseline: ${e.scheme}`);
  }
  return entries;
}

/**
 * Splits findings into blocking (gated impact, not in the baseline), baselined and informational,
 * and lists baseline entries for `scheme` that matched nothing (fixed: remove them).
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
  return { blocking, baselined, informational, stale };
}

export function describe(findings: Finding[]): string {
  return findings
    .map((f) => `${f.scheme} /${f.route} ${f.impact} ${f.rule}: ${f.help}\n    ${f.targets.join("\n    ")}`)
    .join("\n");
}
