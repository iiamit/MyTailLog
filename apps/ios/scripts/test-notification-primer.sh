#!/usr/bin/env bash
# Notification first-run checks need a new device, independent of the ordinary UI suite.
set -euo pipefail
reference=${1:?Pass the reference iPhone simulator UDID}
shift
read -r runtime device_type < <(xcrun simctl list -j devices available | python3 -c '
import json, sys
for runtime, devices in json.load(sys.stdin)["devices"].items():
    for device in devices:
        if device["udid"] == sys.argv[1]:
            print(runtime, device["deviceTypeIdentifier"])
            sys.exit(0)
sys.exit("Reference simulator not found")
' "$reference")
fresh=$(xcrun simctl create "MTL notification primer" "$device_type" "$runtime")
cleanup() {
    xcrun simctl shutdown "$fresh" || true
    xcrun simctl delete "$fresh"
}
trap cleanup EXIT
xcrun simctl bootstatus "$fresh" -b
xcodebuild test-without-building -scheme MyTailLog -destination "id=$fresh" \
    -only-testing:MyTailLogUITests/PrimerUITests "$@"
