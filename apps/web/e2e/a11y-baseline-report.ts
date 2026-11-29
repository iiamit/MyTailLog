// Reports a11y-baseline.json entries that no scheme used in this run (TST-05: the baseline only shrinks).
//   node --import tsx e2e/a11y-baseline-report.ts [e2e-results/a11y] >> "$GITHUB_STEP_SUMMARY"
// v2-a11y.spec.ts judges entries for one scheme inside its own test. An entry for every scheme ("*")
// can only be judged once all three scheme runs have written their findings, so this step does it
// after the suite. Always exits 0: the Playwright step owns the job's pass/fail.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SCHEMES, baselineLabel, staleAcross, validateBaseline, type BaselineEntry, type Finding, type Scheme } from "./a11y-gate";

export function baselineReport(baseline: BaselineEntry[], findingsByScheme: Partial<Record<Scheme, Finding[]>>): string {
  const ran = SCHEMES.filter((s) => findingsByScheme[s]);
  const lines = ["## Accessibility baseline", ""];
  if (!ran.length) return [...lines, "No axe results in this run (v2-a11y.spec.ts did not finish a scheme).", ""].join("\n");
  const missing = SCHEMES.filter((s) => !ran.includes(s));
  if (missing.length) lines.push(`Scheme runs missing: ${missing.join(", ")}. Entries for those schemes are not judged.`, "");
  const stale = staleAcross(baseline, ran.flatMap((s) => findingsByScheme[s]!), ran);
  const judged = staleAcross(baseline, [], ran).length;
  if (!stale.length) lines.push(`${judged} of ${baseline.length} entries in e2e/a11y-baseline.json judged; each still matches a violation.`, "");
  else {
    lines.push(`${stale.length} baseline ${stale.length === 1 ? "entry no longer matches" : "entries no longer match"} anything. Remove ${stale.length === 1 ? "it" : "them"} from e2e/a11y-baseline.json:`, "");
    for (const e of stale) lines.push(`- \`${baselineLabel(e)}\``);
    lines.push("");
  }
  return lines.join("\n");
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("e2e/a11y-baseline-report.ts")) {
  const dir = process.argv[2] ?? "e2e-results/a11y";
  const baseline = validateBaseline(JSON.parse(readFileSync(join(__dirname, "a11y-baseline.json"), "utf8")).entries);
  const findingsByScheme: Partial<Record<Scheme, Finding[]>> = {};
  for (const s of SCHEMES) {
    const file = join(dir, `${s}.json`);
    if (existsSync(file)) findingsByScheme[s] = JSON.parse(readFileSync(file, "utf8"));
  }
  process.stdout.write(`${baselineReport(baseline, findingsByScheme)}\n`);
}
