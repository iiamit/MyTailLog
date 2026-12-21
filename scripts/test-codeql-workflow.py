#!/usr/bin/env python3
"""Keep native sources in CodeQL's compiler trace, rather than silently skipping them."""
from pathlib import Path
import re
import unittest


WORKFLOW = (Path(__file__).resolve().parents[1] / ".github/workflows/codeql.yml").read_text()


class CodeQLWorkflowTests(unittest.TestCase):
    def job(self, name):
        return re.search(rf"^  {name}:\n(.*?)(?=^  \w+:\n|\Z)", WORKFLOW, re.M | re.S)[1]

    def test_all_codeql_steps_share_one_pinned_version(self):
        refs = re.findall(r"uses: github/codeql-action/[\w-]+@([^\s]+)", WORKFLOW)
        self.assertGreaterEqual(len(refs), 6)
        self.assertEqual(len(set(refs)), 1, "CodeQL init and analyze must be upgraded together")
        self.assertRegex(refs[0], r"^[0-9a-f]{40}$")

    def test_dependabot_groups_codeql_for_version_and_security_updates(self):
        config = (Path(__file__).resolve().parents[1] / ".github/dependabot.yml").read_text()
        actions = re.search(r"package-ecosystem: github-actions\n(.*?)(?=^  - package-ecosystem:|\Z)", config, re.M | re.S)[1]
        for kind in ("version-updates", "security-updates"):
            self.assertRegex(actions, rf'applies-to: {kind}\n        patterns:\n          - "github/codeql-action/\*"')

    def test_interpreted_languages_keep_existing_coverage(self):
        job = self.job("interpreted")
        self.assertIn("language: [actions, javascript-typescript, python]", job)
        self.assertIn("build-mode: none", job)
        self.assertIn("category: /language:${{ matrix.language }}", job)

    def test_kotlin_compiles_after_initialization_without_cached_or_daemon_work(self):
        job = self.job("android")
        self.assertIn("languages: java-kotlin\n          build-mode: manual", job)
        self.assertLess(job.index("codeql-action/init@"), job.index(":app:assembleDebug"))
        self.assertLess(job.index(":app:assembleDebug"), job.index("codeql-action/analyze@"))
        for flag in ("--no-daemon", "--no-build-cache", "--rerun-tasks",
                     "-Pkotlin.compiler.execution.strategy=in-process"):
            self.assertIn(flag, job)

    def test_swift_prepares_generated_project_then_traces_fresh_unsigned_build(self):
        job = self.job("swift")
        self.assertIn("runs-on: macos-26", job)
        self.assertIn("DEVELOPER_DIR: /Applications/Xcode_26.6.app/Contents/Developer", job)
        self.assertIn('test "$(xcodebuild -version | sed', job)
        self.assertIn("version <= (6, 3)", job)
        self.assertNotIn("xcode-version.sh", job)
        self.assertNotIn("xcode-select", job)
        self.assertNotIn("Xcode_27", job)
        self.assertIn("languages: swift\n          build-mode: manual", job)
        init = job.index("codeql-action/init@")
        self.assertLess(job.index(":framework:linkDebugFrameworkIosSimulatorArm64"), init)
        self.assertLess(job.index("xcodegen generate --spec project-ci.yml"), init)
        self.assertLess(init, job.index("xcodebuild build"))
        self.assertLess(job.index("xcodebuild build"), job.index("codeql-action/analyze@"))
        for setting in ("-scheme MyTailLog", "generic/platform=iOS Simulator",
                        '-derivedDataPath "$RUNNER_TEMP/codeql-swift"', "ARCHS=arm64",
                        "CODE_SIGNING_ALLOWED=NO"):
            self.assertIn(setting, job)

    def test_schedules_permissions_and_superseded_pr_cancellation(self):
        self.assertIn("pull_request:", WORKFLOW)
        self.assertIn("branches: [main]", WORKFLOW)
        self.assertIn("schedule:", WORKFLOW)
        self.assertIn("workflow_dispatch:", WORKFLOW)
        self.assertIn("cancel-in-progress: ${{ github.event_name == 'pull_request' }}", WORKFLOW)
        for name in ("interpreted", "android", "swift"):
            job = self.job(name)
            self.assertRegex(job, r"timeout-minutes: \d+")
            self.assertIn("permissions:\n      contents: read\n      security-events: write", job)
        self.assertNotIn("continue-on-error:", WORKFLOW)
        self.assertNotIn("pull_request_target:", WORKFLOW)


if __name__ == "__main__":
    unittest.main()
