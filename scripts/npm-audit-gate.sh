#!/usr/bin/env bash
# Fails when any given npm project ships a production dependency with a moderate
# or higher advisory. npm audit reads only the lockfile, so no install is needed.
# Usage: scripts/npm-audit-gate.sh apps/web apps/mobile
# Tested by scripts/test-dependency-audit.py (including a seeded vulnerable lockfile).
set -uo pipefail

if [ "$#" -eq 0 ]; then
  echo "usage: $0 <npm project dir>..." >&2
  exit 2
fi

status=0
for dir in "$@"; do
  if [ ! -f "$dir/package-lock.json" ]; then
    echo "::error::$dir has no package-lock.json to audit"
    status=1
    continue
  fi
  echo "::group::npm audit (production, moderate and higher) in $dir"
  npm audit --prefix "$dir" --omit=dev --audit-level=moderate
  result=$?
  echo "::endgroup::"
  if [ "$result" -ne 0 ]; then
    echo "::error::$dir has production dependencies with moderate or higher advisories (npm audit exit $result)"
    status=1
  fi
done
exit "$status"
