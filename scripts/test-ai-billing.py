#!/usr/bin/env python3
"""Verify the billing migration against disposable, synthetic usage rows."""
from pathlib import Path
from decimal import Decimal
import tempfile
import pgserver
import psycopg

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
        print('AI billing repricing, preserved history and replay checks passed')
    finally:
        server.cleanup()
