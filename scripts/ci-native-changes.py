#!/usr/bin/env python3
"""Classify NUL-delimited git paths for native CI, including removed files, and plan the native jobs.

Without arguments it prints `android=` and `apple=` for the paths on stdin (the PR and push path filter).
With `--event` it prints the whole native plan for the workflow run (ci.yml `changes` job):

  android / apple        the per-push compile and test jobs
  emulator               the Android emulator smoke tests (REL-02): PRs that touch the Android app or the
                         shared core, every scheduled run (nightly) and manual runs
  release_android        bundleRelease + verify-release.py with a throwaway keystore (REL-03)
  release_apple          the unsigned Release archive with the release Xcode (REL-04)

The release jobs run on pushes to main, manual runs, releases and the weekly full run, never on PRs or
redesign/** pushes. The nightly schedule runs only the emulator job, so the macOS and compile jobs are not
repeated every night.
"""
import argparse
import sys

NIGHTLY = "23 5 * * *"


def native_changes(paths):
    shared = ("apps/core/", "packages/", "supabase/", "scripts/",
              ".github/workflows/", "apps/web/src/app/api/", "apps/web/src/lib/")
    both = any(p.startswith(shared) for p in paths)
    return {
        "android": both or any(p.startswith("apps/android/") for p in paths),
        "apple": both or any(p.startswith("apps/ios/") for p in paths),
    }


def plan(event, ref, schedule, paths, full):
    """The native jobs for one workflow run. `full`: no usable diff (new branch, schedule, manual or release run)."""
    nightly = event == "schedule" and schedule == NIGHTLY
    if nightly:
        changes = {"android": False, "apple": False}
    elif full or event not in ("pull_request", "push"):
        changes = {"android": True, "apple": True}
    else:
        changes = native_changes(paths)
    app_paths = any(p.startswith(("apps/android/", "apps/core/")) for p in paths)
    emulator = event in ("schedule", "workflow_dispatch") or (event == "pull_request" and app_paths)
    releasing = (event in ("workflow_dispatch", "release") or (event == "push" and ref == "refs/heads/main")
                 or (event == "schedule" and not nightly))
    return {
        **changes,
        "emulator": emulator,
        "release_android": releasing and changes["android"],
        "release_apple": releasing and changes["apple"],
    }


def main(argv):
    parser = argparse.ArgumentParser()
    parser.add_argument("--event")
    parser.add_argument("--ref", default="")
    parser.add_argument("--schedule", default="")
    parser.add_argument("--full", action="store_true")
    args = parser.parse_args(argv)
    paths = [] if args.full and args.event else sys.stdin.buffer.read().decode("utf-8", errors="surrogateescape").split("\0")
    result = native_changes(paths) if args.event is None else plan(args.event, args.ref, args.schedule, paths, args.full)
    for name, needed in result.items():
        print(f"{name}={str(needed).lower()}")


if __name__ == "__main__":
    main(sys.argv[1:])
