#!/usr/bin/env python3
"""Release checklist: compare a Supabase project's applied migrations with the repo.

Migrations are applied by hand, one file at a time (docs/deploy-prerequisites.md),
so a skipped or misnamed file only shows up as a runtime error. This lists the
migrations recorded in the project's `supabase_migrations.schema_migrations` and
diffs them against supabase/migrations/*.sql. It exits 1 when a repo file in the
checked range has no record, or when the project records a name the repo doesn't
have. It never runs in CI and never changes the project: the only statement it
sends is a SELECT.

    # Management API (personal access token in SUPABASE_ACCESS_TOKEN):
    python scripts/migration-drift.py --project-ref <ref>
    # Or paste the SELECT below into the SQL editor and save the JSON result:
    python scripts/migration-drift.py --applied applied.json

Options:
    --through NNNN   check repo files up to this number (before applying newer ones)
    --baseline NNNN  files up to this number count as applied (default 0062: both
                     projects had every file through 0062 before Supabase's
                     migration history was used; see supabase/README.md)
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import sys
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
QUERY = 'select version, name from supabase_migrations.schema_migrations order by version'
FILE = re.compile(r'^(\d{4})([a-z]?)_(.+)\.sql$')


def repo_migrations(directory: Path = ROOT / 'supabase/migrations') -> list[str]:
    return sorted(p.name[:-4] for p in directory.glob('*.sql') if FILE.match(p.name))


def number(stem: str) -> int:
    return int(stem[:4])


def keys(name: str) -> set[str]:
    """A recorded name matches a file by its full stem or by the part after the number."""
    clean = name.strip().lower().removesuffix('.sql')
    m = re.match(r'^\d{4}[a-z]?_(.+)$', clean)
    return {clean, m.group(1)} if m else {clean}


def drift(repo: list[str], applied: list[str], baseline: int = 62, through: int | None = None) -> dict[str, list[str]]:
    applied_keys: set[str] = set()
    for name in applied:
        applied_keys |= keys(name)
    in_range = [s for s in repo if through is None or number(s) <= through]
    missing = [s for s in in_range if number(s) > baseline and not (keys(s) & applied_keys)]
    repo_keys: set[str] = set()
    for stem in repo:
        repo_keys |= keys(stem)
    unknown = [name for name in applied if not (keys(name) & repo_keys)]
    return {'missing': missing, 'unknown': unknown}


def applied_from_api(ref: str, token: str) -> list[str]:
    if not re.fullmatch(r'[a-z0-9]{20}', ref):
        raise SystemExit('--project-ref must be a Supabase project ref (20 lowercase letters/digits)')
    req = urllib.request.Request(
        f'https://api.supabase.com/v1/projects/{ref}/database/query',
        data=json.dumps({'query': QUERY}).encode(),
        headers={'Authorization': f'Bearer {token}', 'Content-Type': 'application/json', 'User-Agent': 'migration-drift'},
        method='POST',
    )
    # HTTPS host is fixed above; the project ref is restricted to 20 alphanumerics.
    # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
    with urllib.request.urlopen(req, timeout=30) as res:
        return names(json.load(res))


def names(rows: object) -> list[str]:
    if isinstance(rows, dict) and 'result' in rows:
        rows = rows['result']
    if not isinstance(rows, list):
        raise SystemExit('Expected a JSON array of {version, name} rows')
    return [str(r['name'] if isinstance(r, dict) else r) for r in rows if (r.get('name') if isinstance(r, dict) else r)]


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--project-ref')
    source.add_argument('--applied', type=Path, help='JSON result of: ' + QUERY)
    parser.add_argument('--through', type=int)
    parser.add_argument('--baseline', type=int, default=62)
    args = parser.parse_args(argv)

    if args.project_ref:
        token = os.environ.get('SUPABASE_ACCESS_TOKEN')
        if not token:
            raise SystemExit('Set SUPABASE_ACCESS_TOKEN (a personal access token) to read the project')
        applied = applied_from_api(args.project_ref, token)
    else:
        applied = names(json.loads(args.applied.read_text(encoding='utf-8')))

    result = drift(repo_migrations(), applied, args.baseline, args.through)
    print(f'{len(applied)} recorded migration(s); repo files checked after {args.baseline:04d}'
          + (f' through {args.through:04d}' if args.through else ''))
    for stem in result['missing']:
        print(f'  not applied: {stem}.sql')
    for name in result['unknown']:
        print(f'  recorded but not in the repo: {name}')
    if result['missing'] or result['unknown']:
        print('Drift found.')
        return 1
    print('No drift.')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
