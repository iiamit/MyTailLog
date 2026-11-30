"""Small guard against skipping native checks after shared contract changes."""
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("ci_native_changes", Path(__file__).with_name("ci-native-changes.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class NativeChangesTests(unittest.TestCase):
    def test_web_ui_and_docs_do_not_build_native_apps(self):
        self.assertEqual(module.native_changes(["apps/web/src/app/help/page.tsx", "docs/help.md"]),
                         {"android": False, "apple": False})

    def test_platform_source_and_configuration(self):
        for path, platform in [("apps/android/app/build.gradle.kts", "android"),
                               ("apps/ios/MyTailLogUITests/AddUITests.swift", "apple")]:
            with self.subTest(path=path):
                self.assertEqual(module.native_changes([path]),
                                 {"android": platform == "android", "apple": platform == "apple"})

    def test_shared_inputs_always_check_both_platforms(self):
        for path in ["apps/core/api/build.gradle.kts", "packages/shared/fixtures/sync.json",
                     "supabase/migrations/0121_example.sql", "scripts/test-ci-native-changes.py",
                     ".github/workflows/ci.yml", "apps/web/src/app/api/sync/pull/route.ts",
                     "apps/web/src/lib/owner/contracts.ts"]:
            with self.subTest(path=path):
                self.assertEqual(module.native_changes([path]), {"android": True, "apple": True})

    def test_mixed_platform_changes(self):
        self.assertEqual(module.native_changes(["apps/android/deleted.kt", "apps/ios/new.swift"]),
                         {"android": True, "apple": True})


class NativePlanTests(unittest.TestCase):
    """REL-02/03/04: heavy native jobs run nightly, on main and on demand; PRs get the emulator only for app changes."""

    def plan(self, event, paths=(), ref="refs/heads/feature", schedule="", full=False):
        return module.plan(event, ref, schedule, list(paths), full)

    def test_pr_touching_the_android_app_runs_the_emulator_but_no_release_build(self):
        p = self.plan("pull_request", ["apps/android/app/src/main/AndroidManifest.xml"])
        self.assertTrue(p["android"] and p["emulator"])
        self.assertFalse(p["release_android"] or p["release_apple"] or p["apple"])

    def test_pr_touching_only_shared_scripts_compiles_but_skips_the_emulator(self):
        p = self.plan("pull_request", ["scripts/schema-dump.py"])
        self.assertTrue(p["android"] and p["apple"])
        self.assertFalse(p["emulator"])

    def test_core_changes_gate_the_emulator_on_prs(self):
        self.assertTrue(self.plan("pull_request", ["apps/core/sync/build.gradle.kts"])["emulator"])

    def test_redesign_pushes_never_run_release_builds_or_the_emulator(self):
        p = self.plan("push", ["apps/android/a.kt", "apps/ios/b.swift"], ref="refs/heads/redesign/x")
        self.assertEqual(p, {"android": True, "apple": True, "emulator": False,
                             "release_android": False, "release_apple": False})

    def test_main_push_releases_only_the_changed_platform(self):
        p = self.plan("push", ["apps/ios/MyTailLog/App/MyTailLogApp.swift"], ref="refs/heads/main")
        self.assertTrue(p["release_apple"])
        self.assertFalse(p["release_android"])

    def test_nightly_schedule_runs_only_the_emulator(self):
        p = self.plan("schedule", schedule=module.NIGHTLY, full=True)
        self.assertEqual(p, {"android": False, "apple": False, "emulator": True,
                             "release_android": False, "release_apple": False})

    def test_weekly_schedule_and_manual_runs_cover_everything(self):
        for event, schedule in (("schedule", "41 7 * * 0"), ("workflow_dispatch", "")):
            with self.subTest(event=event):
                self.assertTrue(all(self.plan(event, schedule=schedule, full=True).values()))

    def test_new_branch_push_without_a_diff_compiles_both_but_releases_nothing(self):
        p = self.plan("push", ref="refs/heads/redesign/new", full=True)
        self.assertTrue(p["android"] and p["apple"])
        self.assertFalse(p["release_android"] or p["release_apple"] or p["emulator"])


if __name__ == "__main__":
    unittest.main()
