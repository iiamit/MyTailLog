#!/usr/bin/env bash
# Prints IPHONE=<udid> and IPAD=<udid> for the active Xcode's iOS simulator runtime (ci.yml apple job, REL-01).
# Runner images change their device sets, so names are preferences, not requirements.
set -euo pipefail
sdk="$(xcrun --sdk iphonesimulator --show-sdk-version)"
xcrun simctl list -j devices available | python3 -c '
import json, sys
sdk = sys.argv[1].replace(".", "-")
devices = [d for runtime, ds in json.load(sys.stdin)["devices"].items()
           if runtime.endswith("iOS-" + sdk) for d in ds if d.get("isAvailable", True)]
def pick(prefer, prefix, avoid=()):
    names = {d["name"]: d["udid"] for d in devices}
    for name in prefer:
        if name in names: return names[name]
    for d in devices:
        if d["name"].startswith(prefix) and not any(a in d["name"] for a in avoid): return d["udid"]
    sys.exit(f"No {prefix.strip()} simulator for iOS {sys.argv[1]}: {sorted(names)}")
print("IPHONE=" + pick(["iPhone 17", "iPhone 18 Pro", "iPhone 17 Pro"], "iPhone ", avoid=("Duo",)))
print("IPAD=" + pick(["iPad Pro 13-inch (M5)", "iPad Pro 11-inch (M5)"], "iPad "))
' "$sdk"
