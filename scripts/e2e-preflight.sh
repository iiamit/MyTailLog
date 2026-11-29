#!/usr/bin/env bash
# Verifies the TEST Supabase env before e2e.yml spends a browser run: every secret is
# present, the URL is a live Supabase auth API, and the TEST user can log in. Used by
# both e2e.yml legs (the PR leg and the nightly UI_V2_DEFAULT=on leg).
set -eu
umask 077
health_file=$(mktemp)
login_file=$(mktemp)
trap 'rm -f "$health_file" "$login_file"' EXIT
fail=0
for v in TEST_SUPABASE_URL TEST_SUPABASE_ANON_KEY TEST_USER_EMAIL TEST_USER_PASSWORD; do
  [ -n "${!v:-}" ] || { echo "::error::Secret $v is missing/empty"; fail=1; }
done
[ "$fail" = 0 ] || exit 1
case "$TEST_SUPABASE_URL" in
  https://arpirbajxbrjbkldteaz.supabase.co|http://127.0.0.1:54321) ;;
  *) echo "::error::TEST_SUPABASE_URL must be the dedicated TEST project or the local E2E stack"; exit 1;;
esac
code=$(curl -s -o "$health_file" -w '%{http_code}' -H "apikey: $TEST_SUPABASE_ANON_KEY" "$TEST_SUPABASE_URL/auth/v1/health" || echo 000)
echo "auth/v1/health -> HTTP $code"; head -c 200 "$health_file"; echo
grep -qi "GoTrue" "$health_file" || { echo "::error::$TEST_SUPABASE_URL/auth/v1/health is not a live Supabase auth API (got HTML/other). Check the URL + anon key point at the TEST project."; exit 1; }
# Actually log the TEST user in — the browser suite can't authenticate if
# this fails, and "Invalid login credentials" here means the URL, anon key,
# and user aren't all the same project. jq builds the body so a special
# char in the password can't mangle the JSON. Only the error body (never
# the token) is printed.
body=$(jq -n --arg e "$TEST_USER_EMAIL" --arg p "$TEST_USER_PASSWORD" '{email:$e,password:$p}')
lcode=$(curl -s -o "$login_file" -w '%{http_code}' -X POST "$TEST_SUPABASE_URL/auth/v1/token?grant_type=password" -H "apikey: $TEST_SUPABASE_ANON_KEY" -H "Content-Type: application/json" --data "$body" || echo 000)
grep -q access_token "$login_file" || { echo "::error::TEST user login failed (HTTP $lcode) against $TEST_SUPABASE_URL — TEST_USER_EMAIL/TEST_USER_PASSWORD don't match a confirmed account in THIS project. The URL, anon key, and user must all be the same Supabase project. Response: $(head -c 200 "$login_file")"; exit 1; }
rm -f "$login_file"
echo "login preflight -> HTTP $lcode, TEST user authenticates"
