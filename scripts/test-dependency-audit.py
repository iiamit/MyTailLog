"""Guards the dependency gates (SEC-02).

Dependabot must watch every lockfile and Gradle build, and CI must block on moderate
or higher advisories in production npm dependencies. The functional tests run the
real gate against a seeded vulnerable lockfile (it must fail) and a clean one (it
must pass). They query the npm advisory API, so they need network access.
"""
from pathlib import Path
import json
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent
GATE = ROOT / "scripts" / "npm-audit-gate.sh"


def dependabot_entries():
    """(ecosystem, directories) for each update entry, without needing PyYAML."""
    text = (ROOT / ".github" / "dependabot.yml").read_text(encoding="utf-8")
    entries = []
    for block in re.split(r"\n\s*- package-ecosystem:", text)[1:]:
        ecosystem = block.split("\n", 1)[0].strip().strip("\"'")
        dirs = re.findall(r"^\s*directory:\s*[\"']?([^\"'\s]+)", block, re.M)
        listed = re.search(r"^\s*directories:\s*\n((?:\s*-\s*.+\n?)+)", block, re.M)
        if listed:
            dirs += [d.strip().strip("\"'") for d in re.findall(r"-\s*(.+)", listed.group(1))]
        entries.append((ecosystem, set(dirs)))
    return entries


def watched(ecosystem):
    return set().union(*[dirs for eco, dirs in dependabot_entries() if eco == ecosystem] or [set()])


def write_project(directory, deps, packages):
    (directory / "package.json").write_text(json.dumps(
        {"name": "seeded", "version": "1.0.0", "private": True, "dependencies": deps}))
    lock = {"name": "seeded", "version": "1.0.0", "lockfileVersion": 3, "requires": True,
            "packages": {"": {"name": "seeded", "version": "1.0.0", "dependencies": deps}, **packages}}
    (directory / "package-lock.json").write_text(json.dumps(lock))


def run_gate(directory):
    return subprocess.run(["bash", str(GATE), str(directory)], capture_output=True, text=True, timeout=180)


class DependabotTests(unittest.TestCase):
    def test_npm_lockfiles_are_watched(self):
        self.assertIn("/apps/web", watched("npm"))
        self.assertNotIn("/apps/mobile", watched("npm"))

    def test_gradle_builds_are_watched(self):
        self.assertTrue({"/apps/android", "/apps/core"} <= watched("gradle"), watched("gradle"))

    def test_github_actions_still_watched(self):
        self.assertIn("/", watched("github-actions"))


class CiWiringTests(unittest.TestCase):
    def test_ci_runs_the_gate_on_the_current_npm_app(self):
        ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
        self.assertRegex(ci, r"scripts/npm-audit-gate\.sh\s+apps/web(?:\s*\n|$)")
        self.assertNotIn("apps/mobile", ci)
        self.assertNotIn("--prefix ../mobile", ci)
        self.assertIn("python3 scripts/test-dependency-audit.py", ci)

    def test_gate_audits_production_dependencies_at_moderate(self):
        gate = GATE.read_text(encoding="utf-8")
        self.assertIn("--omit=dev", gate)
        self.assertIn("--audit-level=moderate", gate)


class GateBehaviourTests(unittest.TestCase):
    def test_seeded_moderate_dependency_fails(self):
        # uuid 9.0.1: moderate missing buffer bounds check (GHSA-w5hq-g745-h8pq).
        with tempfile.TemporaryDirectory() as tmp:
            write_project(Path(tmp), {"uuid": "9.0.1"}, {"node_modules/uuid": {
                "version": "9.0.1", "resolved": "https://registry.npmjs.org/uuid/-/uuid-9.0.1.tgz"}})
            result = run_gate(tmp)
        self.assertRegex(result.stdout, r"\b1 moderate severity vulnerability\b")
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_seeded_vulnerable_dependency_fails(self):
        # minimist 1.2.5: critical prototype pollution (GHSA-xvch-5gv4-984h).
        with tempfile.TemporaryDirectory() as tmp:
            write_project(Path(tmp), {"minimist": "1.2.5"}, {"node_modules/minimist": {
                "version": "1.2.5", "resolved": "https://registry.npmjs.org/minimist/-/minimist-1.2.5.tgz"}})
            result = run_gate(tmp)
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("minimist", result.stdout)

    def test_clean_lockfile_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            write_project(Path(tmp), {}, {})
            result = run_gate(tmp)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_missing_lockfile_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = run_gate(tmp)
        self.assertNotEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
