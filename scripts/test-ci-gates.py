"""Guards the test gates wired into the workflows (TST-01, TST-05, TST-09, TST-10).

Each gate here is easy to lose in a workflow edit without any test failing, so this
checks the wiring itself: the required `e2e` check keeps its name, the nightly
UI_V2_DEFAULT=on leg and its failure report exist, the copy lint runs in CI, Android
Lint and the release gate tests run in the android job, and the REL-02/03/04 emulator, release bundle and archive jobs keep their wiring, and the nightly mobile live
run skips cleanly without its secret while a manual dispatch still fails.
Plain text parsing on purpose: the runner's system Python has no YAML module.
"""
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORKFLOWS = ROOT / ".github" / "workflows"


def jobs(workflow):
    """{job id: job block text} for a workflow file."""
    text = (WORKFLOWS / workflow).read_text(encoding="utf-8")
    body = text.split("\njobs:\n", 1)[1]
    parts = re.split(r"^  ([A-Za-z0-9_-]+):\n", body, flags=re.M)
    return {parts[i]: parts[i + 1] for i in range(1, len(parts), 2)}


def triggers(workflow):
    text = (WORKFLOWS / workflow).read_text(encoding="utf-8")
    return text.split("\non:\n", 1)[1].split("\n\n", 1)[0]


class E2eLegs(unittest.TestCase):
    def test_full_regressions_use_local_services_without_hosted_secrets(self):
        for job in ("e2e", "e2e-v2"):
            block = jobs("e2e.yml")[job]
            self.assertIn("scripts/start-local-e2e.sh", block)
            self.assertNotIn("secrets.TEST_", block)
            self.assertNotIn("supabase-test-browser", block)
            self.assertIn("stop --no-backup", block)

    def test_hosted_canary_is_bounded_and_never_runs_on_pull_requests(self):
        self.assertNotIn("pull_request", triggers("hosted-smoke.yml"))
        self.assertIn("workflow_dispatch:", triggers("hosted-smoke.yml"))
        self.assertNotIn("push:", triggers("hosted-smoke.yml"))
        block = jobs("hosted-smoke.yml")["hosted-smoke"]
        self.assertIn("E2E_BASE_URL: https://mfb-test.mytaillog.com", block)
        self.assertIn("hosted-smoke.spec.ts oauth-mfb-exchange.spec.ts", block)
        self.assertIn("--retries=0", block)
        self.assertIn("timeout-minutes: 10", block)

    def test_required_pr_check_keeps_its_name_and_the_old_design(self):
        e2e = jobs("e2e.yml")["e2e"]
        self.assertNotRegex(e2e, r"^    name:", "renaming the job breaks branch protection's 'e2e' check")
        self.assertIn('UI_V2_DEFAULT: "off"', e2e)
        self.assertIn("pull_request:", triggers("e2e.yml"))
        self.assertNotIn("matrix:", e2e, "a matrix renames the required check to 'e2e (...)'")

    def test_nightly_v2_leg_reports_failing_specs_and_is_not_on_prs(self):
        v2 = jobs("e2e.yml")["e2e-v2"]
        self.assertIn('UI_V2_DEFAULT: "on"', v2)
        self.assertIn("github.event_name == 'schedule'", v2)
        self.assertIn("needs: e2e", v2, "the legs share the TEST project; run them one after the other")
        self.assertIn("!cancelled()", v2, "a failing or skipped v1 leg must not skip the v2 report")
        self.assertNotIn("pull_request", v2)
        self.assertIn("scripts/e2e-failure-report.mjs e2e-results/results.json", v2)
        self.assertIn("GITHUB_STEP_SUMMARY", v2)
        self.assertIn("schedule:", triggers("e2e.yml"))
        config = (ROOT / "apps/web/playwright.config.ts").read_text(encoding="utf-8")
        self.assertIn('outputFile: "e2e-results/results.json"', config)


class CopyAndAccessibilityGates(unittest.TestCase):
    def test_check_job_runs_the_banned_word_lint(self):
        self.assertIn("packages/shared/scripts/check-strings.mjs", jobs("ci.yml")["check"])

    def test_every_v2_route_has_an_axe_run(self):
        spec = (ROOT / "apps/web/e2e/v2-a11y.spec.ts").read_text(encoding="utf-8")
        rules = (ROOT / "apps/web/e2e/a11y-gate.ts").read_text(encoding="utf-8")
        self.assertIn("aircraftRoutes", spec)
        self.assertIn("for (const scheme of SCHEMES)", spec)
        self.assertIn('forcedColors: "active"', spec)
        self.assertIn('SCHEMES: Scheme[] = ["light", "dark", "forced"]', rules)
        self.assertIn('GATED_IMPACTS = new Set(["serious", "critical"])', rules)

    def test_both_e2e_legs_report_stale_axe_baseline_entries(self):
        # Entries for every scheme can only be judged after all three scheme runs (TST-05: the baseline shrinks).
        for job in ("e2e", "e2e-v2"):
            self.assertIn("e2e/a11y-baseline-report.ts e2e-results/a11y", jobs("e2e.yml")[job], job)

    def test_ios_ui_tests_run_the_accessibility_audit(self):
        audit = (ROOT / "apps/ios/MyTailLogUITests/AccessibilityAuditUITests.swift").read_text(encoding="utf-8")
        self.assertIn("performAccessibilityAudit(for: .all)", audit)
        self.assertIn("xcodebuild test-without-building -scheme MyTailLog", jobs("ci.yml")["apple"])


class AndroidGates(unittest.TestCase):
    def test_android_job_runs_lint_with_a_baseline_and_the_release_gate_tests(self):
        android = jobs("ci.yml")["android"]
        self.assertIn(":app:lintDebug", android)
        self.assertIn("scripts/test_verify_release.py", android)
        gradle = (ROOT / "apps/android/app/build.gradle.kts").read_text(encoding="utf-8")
        self.assertRegex(gradle, r'lint \{[^}]*baseline = file\("lint-baseline.xml"\)')
        self.assertRegex(gradle, r"lint \{[^}]*abortOnError = true")

    def test_android_failures_retain_unit_test_details(self):
        android = jobs("ci.yml")["android"]
        self.assertIn("if: ${{ failure() }}", android)
        self.assertIn("apps/android/**/build/test-results/**", android)
        self.assertIn("apps/android/**/build/reports/tests/**", android)
        self.assertIn("apps/core/**/build/test-results/**", android)
        self.assertIn("apps/core/**/build/reports/tests/**", android)


class ReleaseBuildGates(unittest.TestCase):
    """REL-02, REL-03, REL-04: the emulator, release bundle and Release archive jobs keep their wiring."""

    def test_emulator_job_runs_the_device_smoke_tests_on_the_min_and_current_api(self):
        job = jobs("ci.yml")["android-emulator"]
        self.assertIn("needs.changes.outputs.emulator == 'true'", job)
        self.assertIn("api-level: [29, 35]", job)
        self.assertIn(":app:connectedDebugAndroidTest", job)
        self.assertIn("reactivecircus/android-emulator-runner@", job)
        self.assertIn("if: steps.device.outcome == 'failure'", job, "a hung emulator boot gets one more attempt")
        self.assertIn("Device test counts", job, "the count step decides pass or fail")
        self.assertIn('- cron: "23 5 * * *"', triggers("ci.yml"))
        native = (ROOT / "scripts/ci-native-changes.py").read_text(encoding="utf-8")
        self.assertIn('NIGHTLY = "23 5 * * *"', native, "the nightly cron and the plan must agree")
        tests = ROOT / "apps/android/app/src/androidTest/kotlin/com/mytaillog/app"
        for name in ("LinksSmokeTest", "WorkManagerSmokeTest", "WidgetsSmokeTest", "AccessibilitySmokeTest"):
            self.assertTrue((tests / f"{name}.kt").is_file(), name)
        self.assertIn("enableAccessibilityChecks()", (tests / "AccessibilitySmokeTest.kt").read_text(encoding="utf-8"))

    def test_release_bundle_uses_a_throwaway_key_and_the_verify_gate(self):
        job = jobs("ci.yml")["android-release"]
        self.assertIn("needs.changes.outputs.release_android == 'true'", job)
        self.assertIn("keytool -genkeypair", job)
        self.assertIn("MYTAILLOG_ANDROID_SIGNING_PROPERTIES", job)
        self.assertNotIn("secrets.", job, "never the real upload key")
        self.assertIn(":app:bundleRelease", job)
        self.assertIn("scripts/verify-release.py app/build/outputs/bundle/release/app-release.aab", job)
        self.assertIn("CN=MyTailLog CI throwaway", job)

    def test_ios_root_flows_run_the_real_app_against_a_debug_only_stub(self):
        flows = (ROOT / "apps/ios/MyTailLogUITests/RootFlowUITests.swift").read_text(encoding="utf-8")
        self.assertIn('launchEnvironment["MTL_UI_TEST_ROOT"]', flows)
        backend = (ROOT / "apps/ios/MyTailLog/App/HermeticBackend.swift").read_text(encoding="utf-8")
        self.assertTrue(backend.startswith("#if DEBUG") and backend.rstrip().endswith("#endif"), "Release never compiles the stub")
        app = (ROOT / "apps/ios/MyTailLog/App/MyTailLogApp.swift").read_text(encoding="utf-8")
        self.assertLess(app.index("HermeticRoot.install"), app.index("_store = State(initialValue: SessionStore.shared)"), "install before the Keychain is read")
        core = (ROOT / "apps/core/framework/src/iosMain/kotlin/com/mytaillog/core/OfflineCore.kt").read_text(encoding="utf-8")
        self.assertIn("createStubbedHttpClient(protocolClasses)", core, "the core's sync session uses the same stub")

    def test_notification_first_run_checks_use_a_fresh_owned_simulator(self):
        job = jobs("ci.yml")["apple"]
        self.assertIn("-skip-testing:MyTailLogUITests/PrimerUITests", job)
        self.assertIn('bash scripts/test-notification-primer.sh "$IPHONE"', job)
        self.assertNotIn("continue-on-error:", job, "failed suites must still fail the job")
        helper = (ROOT / "apps/ios/scripts/test-notification-primer.sh").read_text()
        self.assertIn("simctl create", helper)
        self.assertIn('-only-testing:MyTailLogUITests/PrimerUITests', helper)
        self.assertIn('simctl bootstatus "$fresh" -b', helper)
        self.assertIn('simctl delete "$fresh"', helper)
        self.assertIn("trap cleanup EXIT", helper)
        self.assertNotIn("simctl erase", helper)

    def test_apple_phases_are_bounded_serial_and_keep_independent_suite_failures(self):
        job = jobs("ci.yml")["apple"]
        parts = re.split(r"^      - name: (.+)\n", job, flags=re.M)
        steps = dict(zip(parts[1::2], parts[2::2]))
        phases = {
            "Prepare iOS simulators and project": 10,
            "Build iOS tests once for both devices": 15,
            "Boot iPhone": 10,
            "iPhone tests": 35,
            "Boot iPad": 10,
            "iPad tests": 30,
            "Notification first-run tests on a disposable iPhone": 15,
        }
        self.assertEqual([name for name in steps if name in phases], list(phases))
        for name, minutes in phases.items():
            self.assertIn(f"timeout-minutes: {minutes}\n", steps[name], name)
        self.assertIn("    timeout-minutes: 200\n", job, "leave room for the suites, release archive and diagnostics")
        self.assertEqual(job.count("xcodebuild build-for-testing"), 1)
        self.assertIn('scripts/ci-simulators.sh >> "$GITHUB_ENV"', job)
        self.assertLess(steps["Boot iPad"].index('simctl shutdown "$IPHONE"'),
                        steps["Boot iPad"].index('simctl bootstatus "$IPAD"'))
        # Explicit status functions override GitHub's implicit success(). A phone test or boot
        # failure must not skip the iPad or the fresh-device notification suite.
        independent = "${{ !cancelled() && steps.ios-build.outcome == 'success' }}"
        for name in ("Boot iPad", "Notification first-run tests on a disposable iPhone"):
            self.assertIn(f"        if: {independent}\n", steps[name], name)
        for name, boot in (("iPhone tests", "phone"), ("iPad tests", "pad")):
            self.assertIn("!cancelled() && steps.ios-build.outcome == 'success'", steps[name])
            self.assertIn(f"steps.boot-{boot}.outcome == 'success'", steps[name])
        for name in ("iPhone tests", "iPad tests", "Notification first-run tests on a disposable iPhone"):
            self.assertNotIn("CODE_SIGNING_ALLOWED=NO", steps[name], "Keychain tests need normal signing")
            self.assertNotIn("|| true", steps[name].split("read -r -a limits", 1)[1], name)
        self.assertNotIn("continue-on-error:", job)
        self.assertRegex(job, r"defaults:\n      run:\n        shell: bash", "tee must preserve failed test exits via pipefail")

    def test_apple_shell_preserves_pipeline_failures_and_phase_scripts_parse(self):
        job = jobs("ci.yml")["apple"]
        self.assertRegex(job, r"defaults:\n      run:\n        shell: bash")
        # Match GitHub's explicit `shell: bash` invocation. A failing test piped through
        # tee must exit nonzero before any following shell command can hide it.
        result = subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c",
                                 "false | tee /dev/null; exit 0"], capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        scripts = re.findall(r"^        run: \|\n((?:          .*\n)+)", job, flags=re.M)
        self.assertGreaterEqual(len(scripts), 8)
        for script in scripts:
            parsed = subprocess.run(["bash", "-n"], input=script, text=True, capture_output=True)
            self.assertEqual(parsed.returncode, 0, parsed.stderr)

    def test_apple_retains_results_and_logs_even_after_suite_failure(self):
        job = jobs("ci.yml")["apple"]
        artifact = job.split("      - name: Retain Apple test results and phase logs\n", 1)[1]
        self.assertIn("        if: always()\n", artifact)
        self.assertIn("timeout-minutes: 5", artifact)
        self.assertIn("actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9", artifact)
        self.assertIn("path: ${{ runner.temp }}/apple-results/", artifact)
        for phase in ("iphone", "ipad", "primer"):
            self.assertIn(f'-resultBundlePath "$RUNNER_TEMP/apple-results/{phase}.xcresult"', job)
            self.assertIn(f'tee "$RUNNER_TEMP/apple-results/{phase}.log"', job)

    def test_apple_job_uses_the_release_xcode_an_ipad_and_archives_unsigned(self):
        job = jobs("ci.yml")["apple"]
        self.assertIn("apps/ios/scripts/xcode-version.sh --select", job)
        self.assertIn('build-for-testing -scheme MyTailLog -destination "id=$IPHONE" -destination "id=$IPAD"', job)
        self.assertIn('test-without-building -scheme MyTailLog -destination "id=$IPAD"', job)
        self.assertIn("-only-testing:MyTailLogUITests/RootFlowUITests", job)
        self.assertIn("timeout-minutes:", job)
        self.assertIn("needs.changes.outputs.release_apple == 'true'", job)
        self.assertIn("xcodebuild archive", job)
        self.assertIn("CODE_SIGNING_ALLOWED=NO", job)
        self.assertNotIn("secrets.", job)
        release = (ROOT / "apps/ios/scripts/release.sh").read_text(encoding="utf-8")
        self.assertIn('"$ios/scripts/xcode-version.sh"', release, "release.sh checks the same Xcode as CI")
        self.assertLess(release.index("xcode-version.sh"), release.index("testflight.sh"))
        version = (ROOT / "apps/ios/scripts/xcode-version.sh").read_text(encoding="utf-8")
        self.assertIn("xcodeVersion", version)
        self.assertRegex((ROOT / "apps/ios/project.yml").read_text(encoding="utf-8"), r'(?m)^  xcodeVersion: "\d+\.\d+"$')


class MobileLiveSchedule(unittest.TestCase):
    def run_account(self, secret, required):
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "out"
            summary = Path(directory) / "summary"
            env = {**os.environ, "MTL_QA_USER_JSON": secret, "MTL_QA_REQUIRED": required,
                   "GITHUB_OUTPUT": str(out), "GITHUB_STEP_SUMMARY": str(summary)}
            result = subprocess.run(["bash", str(ROOT / "scripts/mobile-live-account.sh")], env=env,
                                    capture_output=True, text=True)
            return (result.returncode, out.read_text() if out.exists() else "",
                    result.stdout, summary.read_text() if summary.exists() else "")

    def test_nightly_schedule_and_device_jobs_wait_for_the_account(self):
        self.assertIn("schedule:", triggers("mobile-live-test.yml"))
        self.assertIn("workflow_dispatch:", triggers("mobile-live-test.yml"))
        all_jobs = jobs("mobile-live-test.yml")
        self.assertIn("github.event_name == 'schedule' && '0' || '1'", all_jobs["account"])
        for name in ("android-live", "ios-live"):
            self.assertIn("needs: account", all_jobs[name])
            self.assertIn("if: needs.account.outputs.ready == 'true'", all_jobs[name])
        self.assertIn("TEST_RUNNER_MTL_QA_USER_JSON: ${{ secrets.MTL_QA_USER_JSON }}", all_jobs["ios-live"])
        self.assertIn('TEST_RUNNER_MTL_QA_REQUIRED: "1"', all_jobs["ios-live"])

    def test_scheduled_run_without_the_secret_skips_with_a_notice(self):
        code, out, stdout, summary = self.run_account("", "0")
        self.assertEqual(code, 0)
        self.assertIn("ready=false", out)
        self.assertIn("::notice", stdout)
        self.assertIn("MTL_QA_USER_JSON", summary)

    def test_dispatch_without_the_secret_still_fails(self):
        code, out, stdout, _ = self.run_account("", "1")
        self.assertEqual(code, 1)
        self.assertIn("::error", stdout)

    def test_with_the_secret_both_kinds_of_run_proceed(self):
        for required in ("0", "1"):
            with self.subTest(required=required):
                code, out, _, _ = self.run_account('{"email":"qa@example.test"}', required)
                self.assertEqual(code, 0)
                self.assertIn("ready=true", out)


if __name__ == "__main__":
    unittest.main()
