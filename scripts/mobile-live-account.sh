#!/usr/bin/env bash
# Decides whether mobile-live-test.yml can run its test-backend checks.
#   MTL_QA_USER_JSON   the TEST-backend QA account (repo secret; may be empty)
#   MTL_QA_REQUIRED    1 = a missing account is a failure (manual dispatches)
#                      0 = a missing account skips cleanly with a notice (the nightly schedule)
# Writes ready=true|false to $GITHUB_OUTPUT (stdout when unset) and a line to the job summary.
set -u
out="${GITHUB_OUTPUT:-/dev/stdout}"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
if [ -n "${MTL_QA_USER_JSON:-}" ]; then
  echo "ready=true" >> "$out"
  exit 0
fi
if [ "${MTL_QA_REQUIRED:-1}" = "0" ]; then
  msg="Skipped: the MTL_QA_USER_JSON secret is not configured, so the test-backend checks did not run. Add the TEST-backend QA account as that repository secret to enable the nightly run."
  echo "::notice title=Mobile test-backend checks skipped::$msg"
  echo "$msg" >> "$summary"
  echo "ready=false" >> "$out"
  exit 0
fi
echo "::error title=Missing QA account::Configure MTL_QA_USER_JSON with the test-backend QA account"
echo "ready=false" >> "$out"
exit 1
