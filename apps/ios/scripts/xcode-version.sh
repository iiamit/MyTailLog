#!/usr/bin/env bash
# The release Xcode is apps/ios/project.yml's xcodeVersion: release.sh, testflight.sh and CI all build with it (REL-04).
#   xcode-version.sh            fail unless the active Xcode is the release Xcode (release.sh runs this first)
#   xcode-version.sh --select   switch to /Applications/Xcode_<version>.app first (CI runners; uses sudo)
set -euo pipefail

ios="$(cd "$(dirname "$0")/.." && pwd)"
want="$(sed -n 's/^  xcodeVersion: "\([0-9.]*\)"$/\1/p' "$ios/project.yml")"
[[ -n "$want" ]] || { echo "No xcodeVersion in $ios/project.yml" >&2; exit 1; }

if [[ "${1:-}" == "--select" ]]; then
  app="/Applications/Xcode_${want}.app"
  if [[ ! -d "$app" ]]; then
    echo "::error::Xcode $want (apps/ios/project.yml) is not installed on this runner. Installed: $(ls -d /Applications/Xcode*.app 2>/dev/null | tr '\n' ' ')"
    exit 1
  fi
  sudo xcode-select -s "$app/Contents/Developer"
fi

have="$(xcodebuild -version | sed -n 's/^Xcode //p' | head -1)"
if [[ "$have" != "$want" ]]; then
  echo "Xcode $have is active, but releases build with Xcode $want (apps/ios/project.yml xcodeVersion)." >&2
  echo "Select it with: sudo xcode-select -s /Applications/Xcode_${want}.app/Contents/Developer" >&2
  exit 1
fi
echo "Release toolchain: $(xcodebuild -version | tr '\n' ' ')"
