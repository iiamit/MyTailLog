#!/usr/bin/env python3
"""Verify billing corrections and service-only admin totals against disposable usage rows."""
from pathlib import Path
from decimal import Decimal
from datetime import timedelta, timezone
import tempfile
import pgserver
import psycopg
from psycopg import sql

ROOT = Path(__file__).resolve().parents[1]

with tempfile.TemporaryDirectory(prefix='mtl-ai-billing-') as directory:
    server = pgserver.get_server(Path(directory) / 'data', cleanup_mode='delete')
    try:
        with psycopg.connect(server.get_uri(), autocommit=True) as db:
            db.execute('''create table public.ai_usage (
                model text primary key, provider text, input_tokens integer, output_tokens integer,
                cost_usd numeric(12,6))''')
            db.execute('''insert into public.ai_usage values
                ('claude-opus-4-8', 'anthropic', 1000000, 1000000, 90),
                ('claude-opus-4-5-20251101', 'anthropic', 1000000, 0, 15),
                ('claude-opus-4-1', 'anthropic', 1000000, 1000000, 90),
                ('claude-opus-4-7', 'anthropic', 1000000, 1000000, 30),
                ('gpt-5.6-sol', 'openai', 1000000, 1000000, 35),
                ('__reserve__', 'anthropic', 0, 0, 0.5)''')
            migration = (ROOT / 'supabase/migrations/0236_ai_billing_metadata.sql').read_text()
            db.execute(migration)
            rows = {row[0]: row[1:] for row in db.execute('select model, cost_usd, billing_metadata from public.ai_usage')}
            assert rows['claude-opus-4-8'][0] == Decimal('30')
            assert rows['claude-opus-4-8'][1]['previous_cost_usd'] == 90
            assert rows['claude-opus-4-8'][1]['repriced_at']
            assert rows['claude-opus-4-5-20251101'][0] == Decimal('5')
            for model, cost in [('claude-opus-4-1', '90'), ('claude-opus-4-7', '30'),
                                ('gpt-5.6-sol', '35'), ('__reserve__', '0.5')]:
                assert rows[model] == (Decimal(cost), None), rows[model]
            # The correction itself is replay-safe; migration DDL is intentionally one-time.
            db.execute(migration[migration.index('update public.ai_usage'):])
            replay = {row[0]: row[1:] for row in db.execute('select model, cost_usd, billing_metadata from public.ai_usage')}
            assert replay == rows
            # Exercise the admin RPC against isolated rows, including sponsored calls and UTC boundaries.
            db.execute('drop table public.ai_usage')
            db.execute("""create table public.ai_usage (
                user_id uuid, route text, model text, cost_usd numeric,
                used_own_key boolean, created_at timestamptz);
                create role anon; create role authenticated; create role service_role;
                grant usage on schema public to anon, authenticated, service_role;
                grant select on public.ai_usage to service_role;""")
            db.execute((ROOT / 'supabase/migrations/0237_admin_shared_ai_daily.sql').read_text())
            db.execute("""with bounds as (select (current_timestamp at time zone 'UTC')::date as today)
                insert into public.ai_usage
                select ('00000000-0000-0000-0000-00000000000' || user_number)::uuid,
                    route, model, cost, own_key,
                    ((today + day_offset)::timestamp at time zone 'UTC') + hour_offset * interval '1 hour'
                from bounds cross join (values
                    (1, 'extract', 'claude-opus-5-5', 0.0, false, 0, 0),
                    (2, 'ask', 'gpt-6.1-sol', 0.5, false, 0, 2),
                    (1, 'extract', 'claude-opus-5-5', 0.75, false, 0, 4),
                    (1, 'extract', 'claude-opus-5-5', 1.25, false, -1, 23),
                    (1, 'extract', 'claude-opus-5-5', 0.7, false, -13, 0),
                    (1, 'extract', 'claude-opus-5-5', 99.0, true, 0, 3),
                    (1, '__reserve__', 'claude-opus-5-5', 99.0, false, 0, 3),
                    (1, 'extract', '__reserve__', 99.0, false, 0, 3),
                    (1, 'ask', '__ask_pending__', 0.0, false, 0, 3),
                    (1, 'extract', 'claude-opus-5-5', 99.0, false, -14, 23),
                    (1, 'extract', 'claude-opus-5-5', 99.0, false, 1, 0)
                ) rows(user_number, route, model, cost, own_key, day_offset, hour_offset)""")
            today = db.execute("select (current_timestamp at time zone 'UTC')::date").fetchone()[0]
            db.execute("set timezone = 'Pacific/Honolulu'")
            db.execute('set role service_role')
            days = db.execute('select * from public.admin_shared_ai_daily()').fetchall()
            assert len(days) == 14 and days[0][0] == today and days[-1][0] == today - timedelta(days=13)
            assert days[0][1:4] == (3, 2, Decimal('1.25')), days[0]
            assert days[0][4].astimezone(timezone.utc).isoformat() == str(today) + 'T04:00:00+00:00'
            assert days[1][1:4] == (1, 1, Decimal('1.25'))
            assert days[-1][1:4] == (1, 1, Decimal('0.7'))
            assert all(row[1:] == (0, 0, Decimal('0'), None) for row in days[2:-1])
            assert sum(row[1] for row in days) == 5
            db.execute('reset role')
            assert db.execute("select not prosecdef and provolatile='s' from pg_proc where oid='public.admin_shared_ai_daily()'::regprocedure").fetchone()[0]
            for role in ['anon', 'authenticated']:
                assert not db.execute("select has_function_privilege(%s, 'public.admin_shared_ai_daily()', 'EXECUTE')", (role,)).fetchone()[0]
                db.execute(sql.SQL('set role {}').format(sql.Identifier(role)))
                try:
                    db.execute('select * from public.admin_shared_ai_daily()')
                    raise AssertionError(role + ' read shared usage')
                except psycopg.errors.InsufficientPrivilege:
                    pass
                finally:
                    db.execute('reset role')
        print('AI billing repricing and admin usage UTC, zero-cost, exclusion and access checks passed')
    finally:
        server.cleanup()
