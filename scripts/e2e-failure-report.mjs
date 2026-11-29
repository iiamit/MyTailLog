#!/usr/bin/env node
// Turns a Playwright JSON report into a Markdown failure report for the GitHub job summary.
//   node scripts/e2e-failure-report.mjs <results.json> [heading] >> "$GITHUB_STEP_SUMMARY"
// Lists every spec that failed (after retries) and every flaky one, grouped by file, so the
// nightly UI_V2_DEFAULT=on leg says which specs break under the new design without anyone
// opening the HTML report. Always exits 0: the Playwright step owns the job's pass/fail.
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Every test in the report as { file, title, project, status, error }. */
export function collectTests(report) {
  const out = [];
  const walk = (suite, file, titles) => {
    const here = suite.file ?? file;
    const path = suite.title && suite.title !== here ? [...titles, suite.title] : titles;
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const last = (t.results ?? []).at(-1);
        out.push({
          file: spec.file ?? here ?? "(unknown file)",
          title: [...path, spec.title].filter(Boolean).join(" › "),
          project: t.projectName ?? "",
          status: t.status ?? (spec.ok ? "expected" : "unexpected"),
          error: firstLine(last?.error?.message ?? last?.errors?.[0]?.message ?? ""),
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, here, path);
  };
  for (const s of report.suites ?? []) walk(s, s.file, []);
  return out;
}

// Playwright error messages carry ANSI colour codes and long call logs; keep one readable line.
function firstLine(message) {
  // eslint-disable-next-line no-control-regex
  const plain = String(message).replace(/\u001b\[[0-9;]*m/g, "").trim();
  const line = plain.split("\n").find((l) => l.trim()) ?? "";
  return line.length > 200 ? `${line.slice(0, 197)}...` : line;
}

const cell = (s) => String(s).replace(/[\\|]/g, "\\$&").replace(/\r?\n/g, " ");

/** The Markdown report. `heading` names the leg, e.g. "E2E with UI_V2_DEFAULT=on". */
export function failureReport(report, heading = "E2E failure report") {
  const tests = collectTests(report);
  const failed = tests.filter((t) => t.status === "unexpected");
  const flaky = tests.filter((t) => t.status === "flaky");
  const passed = tests.filter((t) => t.status === "expected").length;
  const skipped = tests.filter((t) => t.status === "skipped").length;
  const lines = [`## ${heading}`, ""];
  lines.push(`${passed} passed · ${failed.length} failed · ${flaky.length} flaky · ${skipped} skipped`, "");
  const errors = (report.errors ?? []).map((e) => firstLine(e.message ?? e)).filter(Boolean);
  if (errors.length) {
    lines.push("### Run errors", "", ...errors.map((e) => `- ${cell(e)}`), "");
  }
  if (failed.length) {
    const files = [...new Set(failed.map((t) => t.file))].sort();
    lines.push(`### Failing specs (${files.length} files)`, "", "| Spec file | Test | First error line |", "|---|---|---|");
    for (const f of files) {
      for (const t of failed.filter((x) => x.file === f)) lines.push(`| ${cell(f)} | ${cell(t.title)} | ${cell(t.error)} |`);
    }
    lines.push("");
  } else if (!errors.length) {
    lines.push("No failing specs.", "");
  }
  if (flaky.length) {
    lines.push("### Flaky (passed on retry)", "", ...flaky.map((t) => `- ${cell(t.file)}: ${cell(t.title)}`), "");
  }
  return lines.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [path, heading] = process.argv.slice(2);
  if (!path || !existsSync(path)) {
    console.log(`## ${heading ?? "E2E failure report"}\n\nNo Playwright JSON report at ${path ?? "(no path given)"}: the run stopped before tests started (see the job log).\n`);
  } else {
    console.log(failureReport(JSON.parse(readFileSync(path, "utf8")), heading));
  }
}
