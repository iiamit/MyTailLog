import { test } from "node:test";
import assert from "node:assert/strict";
import { collectTests, failureReport } from "../../../scripts/e2e-failure-report.mjs";

// TST-01: the nightly UI_V2_DEFAULT=on leg writes this report to the job summary.
const report = {
  suites: [
    {
      title: "smoke.spec.ts",
      file: "smoke.spec.ts",
      specs: [
        { title: "dashboard renders", file: "smoke.spec.ts", ok: false, tests: [{ projectName: "chromium", status: "unexpected", results: [{ status: "failed", error: { message: "\u001b[31mError: expect(locator).toBeVisible()\u001b[39m\n\nLocator: getByText('N734DM')" } }] }] },
        { title: "login page", file: "smoke.spec.ts", ok: true, tests: [{ projectName: "chromium", status: "expected", results: [{ status: "passed" }] }] },
      ],
      suites: [
        {
          title: "squawk | flow",
          file: "smoke.spec.ts",
          specs: [{ title: "opens", file: "smoke.spec.ts", ok: true, tests: [{ projectName: "chromium", status: "flaky", results: [{ status: "failed" }, { status: "passed" }] }] }],
        },
      ],
    },
    {
      title: "v2-routes.spec.ts",
      file: "v2-routes.spec.ts",
      specs: [{ title: "every screen", file: "v2-routes.spec.ts", ok: true, tests: [{ projectName: "chromium", status: "skipped", results: [] }] }],
    },
  ],
};

test("collects every test with its file, describe path and final status", () => {
  const tests = collectTests(report);
  assert.equal(tests.length, 4);
  assert.deepEqual(tests.map((t) => t.status), ["unexpected", "expected", "flaky", "skipped"]);
  assert.equal(tests[2].title, "squawk | flow › opens");
  assert.equal(tests[0].error, "Error: expect(locator).toBeVisible()", "ANSI codes and the call log are dropped");
});

test("the report lists failing specs by file, flaky ones apart, and escapes table pipes", () => {
  const md = failureReport(report, "E2E with UI_V2_DEFAULT=on");
  assert.match(md, /^## E2E with UI_V2_DEFAULT=on/);
  assert.match(md, /1 passed · 1 failed · 1 flaky · 1 skipped/);
  assert.match(md, /### Failing specs \(1 files\)/);
  assert.match(md, /\| smoke\.spec\.ts \| dashboard renders \| Error: expect\(locator\)\.toBeVisible\(\) \|/);
  assert.match(md, /### Flaky[^\n]*\n\n- smoke\.spec\.ts: squawk \\\| flow › opens/);
  assert.doesNotMatch(md, /v2-routes/);
});

test("a green run says so; run-level errors are listed", () => {
  const green = { suites: [report.suites[1]] };
  assert.match(failureReport(green), /No failing specs\./);
  const broken = { suites: [], errors: [{ message: "Error: Timed out waiting 240000ms from config.webServer." }] };
  const md = failureReport(broken);
  assert.match(md, /### Run errors\n\n- Error: Timed out waiting 240000ms/);
  assert.doesNotMatch(md, /No failing specs/);
});

test("a backslash before a pipe cannot escape the table delimiter protection", () => {
  const tricky = structuredClone(report);
  tricky.suites[0].specs[0].title = String.raw`path\| value`;
  assert.ok(failureReport(tricky).includes(String.raw`path\\\| value`));
});
