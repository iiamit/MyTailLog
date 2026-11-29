#!/usr/bin/env python3
"""REL-06: distinct users per day on sync v1 and v2 (0215), under authenticated RLS on a disposable Postgres."""
from pathlib import Path
import runpy, unittest, uuid
import psycopg
base = runpy.run_path(str(Path(__file__).with_name('test-audit-database.py')))
connect, rpc = base['connect'], base['rpc']


def user():
    uid = str(uuid.uuid4())
    with connect() as db:
        db.execute('insert into auth.users(id,email) values(%s,%s)', (uid, f'{uid}@test.invalid'))
    return uid


def note(uid, protocol):
    with connect(uid) as db:
        rpc(db, 'note_sync_protocol', protocol)


def today_counts():
    with connect() as db:
        row = db.execute("select v1_users, v2_users from admin_sync_protocol_daily where day=(now() at time zone 'utc')::date").fetchone()
    return tuple(row) if row else (0, 0)


class SyncProtocolCounts(unittest.TestCase):
    @classmethod
    def setUpClass(cls): base['bootstrap']()

    def test_distinct_users_per_protocol_and_day(self):
        before = today_counts()
        a, b = user(), user()
        for _ in range(3): note(a, 'v2')  # every page of a sync calls it
        note(a, 'v1')                      # the same owner on the old app too
        note(b, 'v2')
        v1, v2 = today_counts()
        self.assertEqual((v1 - before[0], v2 - before[1]), (1, 2))

    def test_records_only_the_callers_own_account(self):
        a = user()
        note(a, 'v1')
        with connect() as db:
            rows = db.execute('select protocol, user_id::text from sync_protocol_user_day where user_id=%s', (a,)).fetchall()
        self.assertEqual(rows, [('v1', a)])

    def test_signed_out_and_unknown_protocols_are_refused(self):
        with connect() as db:
            db.execute('set role authenticated')
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                rpc(db, 'note_sync_protocol', 'v2')
        with self.assertRaises(psycopg.errors.InvalidParameterValue):
            note(user(), 'v3')

    def test_users_can_neither_read_nor_write_the_rows(self):
        a = user()
        note(a, 'v2')
        with connect(a) as db:
            self.assertEqual(db.execute('select count(*) from sync_protocol_user_day').fetchone()[0], 0)
        with connect(a) as db:
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                db.execute("insert into sync_protocol_user_day(day,protocol,user_id) values(current_date,'v1',%s)", (str(uuid.uuid4()),))

    def test_rows_go_with_the_account_and_old_days_are_pruned(self):
        a, b = user(), user()
        with connect() as db:
            db.execute("insert into sync_protocol_user_day(day,protocol,user_id) values((now() at time zone 'utc')::date - 401,'v1',%s)", (b,))
        note(a, 'v2')  # a new row for today prunes days past 400
        with connect() as db:
            self.assertEqual(db.execute('select count(*) from sync_protocol_user_day where user_id=%s', (b,)).fetchone()[0], 0)
            db.execute('delete from auth.users where id=%s', (a,))
            self.assertEqual(db.execute('select count(*) from sync_protocol_user_day where user_id=%s', (a,)).fetchone()[0], 0)


if __name__ == '__main__':
    unittest.main(verbosity=2)
