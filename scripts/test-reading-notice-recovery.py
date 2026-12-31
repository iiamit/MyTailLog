#!/usr/bin/env python3
"""Exercise notice recovery against disposable PostgreSQL, never a configured database."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import UUID
import tempfile
import pgserver
import psycopg
from psycopg import sql

ROOT = Path(__file__).resolve().parents[1]


def ident(number):
    return UUID(int=number)


with tempfile.TemporaryDirectory(prefix='mtl-reading-notices-') as directory:
    server = pgserver.get_server(Path(directory) / 'data', cleanup_mode='delete')
    try:
        uri = server.get_uri()
        with psycopg.connect(uri, autocommit=True) as db:
            db.execute('''
                create role anon; create role authenticated; create role service_role;
                create table scan_batch (id uuid primary key, aircraft_id uuid, created_by uuid,
                    expected_pages int not null check(expected_pages between 1 and 2000),
                    completed_at timestamptz, notified_at timestamptz);
                create table page (id uuid primary key, batch_id uuid references scan_batch,
                    extraction_status text not null, needs_look boolean default false);
                create index page_batch_idx on page(batch_id);
                create table log_entry (page_id uuid, owner_confirmed boolean);
                create table notification (user_id uuid, aircraft_id uuid, kind text,
                    title text, body text, deep_link text, actions jsonb, payload jsonb);
                grant usage on schema public to service_role;
                grant select on scan_batch, page to service_role;
            ''')
            db.execute((ROOT / 'supabase/migrations/0107_notification_recovery.sql').read_text())
            db.execute((ROOT / 'supabase/migrations/0238_ready_reading_batch_notices.sql').read_text())
            # Count actual row writes, standing in for updated_at/change-feed triggers.
            db.execute('''create table batch_writes (id uuid);
                create function count_batch_write() returns trigger language plpgsql as $$
                begin insert into batch_writes values(new.id); return new; end $$;
                create trigger count_batch_write after update on scan_batch
                for each row execute function count_batch_write();''')

            def batch(number, statuses, expected=None, completed=False, notified=False):
                db.execute('insert into scan_batch values(%s,%s,%s,%s,%s,%s)',
                    (ident(number), ident(9999), ident(8888), expected or max(1, len(statuses)),
                     '2026-01-01Z' if completed else None, '2026-01-02Z' if notified else None))
                for index, status in enumerate(statuses):
                    db.execute('insert into page(id,batch_id,extraction_status) values(%s,%s,%s)',
                        (ident(number * 10000 + index), ident(number), status))

            batch(1, [])
            batch(2, ['extracted'], expected=2)
            for number, status in enumerate(['queued', 'processing', 'waiting_allowance'], 3):
                batch(number, ['extracted', status])
            batch(6, ['extracted', 'failed'])  # Last-page worker crash: no completed_at yet.
            batch(7, ['extracted'], completed=True)  # Failed push must remain retryable.
            batch(8, ['failed'], completed=True, notified=True)
            batch(9, ['extracted', 'queued'], expected=1)  # Surplus pending page also blocks.
            batch(10, ['failed', 'extracted'], expected=1)  # Surplus terminal pages are fine.

            def ready(after=None):
                return [row[0] for row in db.execute(
                    'select id from ready_reading_batch_notices(%s)', (after,))]

            assert ready() == [ident(6), ident(7), ident(10)]
            assert ready(ident(6)) == [ident(7), ident(10)]
            for role in ['anon', 'authenticated']:
                assert not db.execute("select has_function_privilege(%s, 'ready_reading_batch_notices(uuid)', 'execute')", (role,)).fetchone()[0]
            db.execute('set role service_role')
            assert ready() == [ident(6), ident(7), ident(10)]
            db.execute('reset role')

            def complete(_):
                with psycopg.connect(uri, autocommit=True) as worker:
                    return worker.execute('select complete_reading_batch(%s)', (ident(6),)).fetchone()[0]

            with ThreadPoolExecutor(max_workers=8) as workers:
                results = list(workers.map(complete, range(8)))
            assert results.count(True) == 1 and results.count(False) == 7, results
            assert db.execute('select count(*) from notification').fetchone()[0] == 1
            assert db.execute('select count(*) from batch_writes where id=%s', (ident(6),)).fetchone()[0] == 1
            assert ident(6) in ready(), 'Completion without push stamp must remain recoverable'
            # Previously completed batch with a missing inbox message is repaired without a row update.
            assert not db.execute('select complete_reading_batch(%s)', (ident(7),)).fetchone()[0]
            assert db.execute('select count(*) from notification').fetchone()[0] == 2
            assert db.execute('select count(*) from batch_writes where id=%s', (ident(7),)).fetchone()[0] == 0
            db.execute('update scan_batch set notified_at=now() where id in (%s,%s)', (ident(6), ident(7)))
            assert ready() == [ident(10)]
            # Empty/incomplete/parked batches do not complete or create inbox messages.
            for number in range(1, 6):
                assert not db.execute('select complete_reading_batch(%s)', (ident(number),)).fetchone()[0]
            assert db.execute('select count(*) from notification').fetchone()[0] == 2
            for number in range(100, 305):
                batch(number, ['extracted'])
            found, after = [], None
            while True:
                rows = ready(after)
                found.extend(rows)
                if len(rows) < 100:
                    break
                after = rows[-1]
            assert found == [ident(10)] + [ident(n) for n in range(100, 305)]
            # Existing per-batch lease remains exclusive across simultaneous connections.
            def claim(_):
                with psycopg.connect(uri, autocommit=True) as worker:
                    return worker.execute("select claim_background_job('reading-notice:test')").fetchone()[0]
            with ThreadPoolExecutor(max_workers=8) as workers:
                tokens = [token for token in workers.map(claim, range(8)) if token]
            assert len(tokens) == 1
            db.execute("select release_background_job('reading-notice:test',%s)", (tokens[0],))
            assert claim(None), 'Released lease must permit a later push retry'
            # Explain the SQL body too: SET search_path prevents function inlining.
            lookup = (ROOT / 'supabase/migrations/0238_ready_reading_batch_notices.sql').read_text().split('$$', 2)[1]
            # Compose only the trusted, checked-in migration body; bind its cursor separately.
            explain = sql.SQL('explain (analyze, buffers) {}').format(sql.SQL(lookup.replace('p_after', '%(after)s::uuid')))
            plan = db.execute(explain, {'after': None}).fetchall()
            print('\n'.join(row[0] for row in plan))
        print('Reading notice readiness, pagination, concurrent completion, leases, inbox recovery and access checks passed')
    finally:
        server.cleanup()
