#!/bin/sh
set -eu

# Build and publish the native Android app (apps/android) to Google Play,
# headlessly, through scripts/play.mjs (the Play Developer API).
#
# Requires:
#   - JDK 21 + Android SDK (JAVA_HOME / ANDROID_HOME) and Node 22+.
#   - ~/.config/mytaillog/android/signing.properties (Play upload keystore) and,
#     for FCM, apps/android/app/google-services.json.
#   - ~/.gradle/gradle.properties with mytaillog.supabaseUrl/supabaseKey/apiUrl.
#   - ~/.config/mytaillog/android/play-service-account.json (Play Publisher API).
#
# Usage: scripts/release.sh <mode> [--dry-run]
#   check            inspect Play tracks and the current bundle versions
#   draft            build a signed AAB and upload it as an internal-testing DRAFT (no testers)
#   internal         release the uploaded draft to internal testers
#   closed           promote the completed internal bundle to the closed (alpha) track
#   rollout <pct>    staged production rollout: 5, 20, 50, then 100 (completes it)
#   halt             halt a production rollout in progress
#
# --dry-run prints the track update without credentials or network (draft skips the build too).

MODE=${1:-check}
ANDROID=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)        # apps/android
shift || true

case "$MODE" in
  draft)
    case " $* " in *" --dry-run "*) ;; *)
      echo "Building signed release AAB"
      (cd "$ANDROID" && ./gradlew --console=plain :app:lintRelease :app:bundleRelease)
      python3 "$ANDROID/scripts/verify-release.py" "$ANDROID/app/build/outputs/bundle/release/app-release.aab"
      # Preserve the exact bundle (including mappings) before Gradle overwrites the next build.
      ARCHIVE="$ANDROID/build/releases/$(date -u +%Y%m%dT%H%M%SZ)"
      mkdir -p "$ARCHIVE"
      cp "$ANDROID/app/build/outputs/bundle/release/app-release.aab" "$ARCHIVE/"
    ;; esac
    node "$ANDROID/scripts/play.mjs" draft "$@"
    ;;
  check|internal|closed|rollout|halt)
    node "$ANDROID/scripts/play.mjs" "$MODE" "$@"
    ;;
  *)
    echo "Usage: $0 <check|draft|internal|closed|rollout 5|20|50|100|halt> [--dry-run]" >&2
    exit 1
    ;;
esac
