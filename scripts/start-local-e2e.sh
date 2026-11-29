#!/usr/bin/env bash
# Disposable Auth/PostgREST/Storage for browser and simulator tests. Never links a hosted project.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORKDIR=${1:?Usage: start-local-e2e.sh <empty-directory> <env-file>}
ENV_FILE=${2:?Supply an environment file outside the repository}
umask 077
if docker container inspect supabase_db_mytaillog-e2e >/dev/null 2>&1 ||
   docker volume inspect supabase_db_mytaillog-e2e >/dev/null 2>&1; then
  echo "A local E2E stack already exists. Stop it with --no-backup before starting a fresh run." >&2
  exit 1
fi
mkdir -p "$WORKDIR"
python3 - "$ROOT" "$WORKDIR" <<'PY'
import pathlib, sys
root, target = map(pathlib.Path, sys.argv[1:])
if any(target.iterdir()):
    raise SystemExit('Local E2E directory must be empty; stop the old stack before removing it.')
folder = target / 'supabase'
(folder / 'migrations').mkdir(parents=True)
config = (root / 'supabase/config.toml').read_text().replace('project_id = "mytaillog"', 'project_id = "mytaillog-e2e"')
(folder / 'config.toml').write_text(config)
# Historical filenames include duplicate numbers and letter suffixes. Preserve their
# established lexical order, giving the CLI a unique numeric version for each file.
for number, file in enumerate(sorted((root / 'supabase/migrations').glob('*.sql')), 1):
    (folder / 'migrations' / f'{number:014d}_{file.stem}.sql').write_bytes(file.read_bytes())
PY
npm exec --yes --package=supabase@3.4.0 -- supabase --workdir "$WORKDIR" start \
  --exclude studio,postgres-meta,realtime,edge-runtime,logflare,vector,supavisor,imgproxy
npm exec --yes --package=supabase@3.4.0 -- supabase --workdir "$WORKDIR" status -o env > "$ENV_FILE"
cd "$ROOT/apps/web"
node --env-file="$ENV_FILE" --import tsx scripts/seed-local-e2e.ts "$ENV_FILE"
