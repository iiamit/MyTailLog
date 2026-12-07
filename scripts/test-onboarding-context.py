#!/usr/bin/env python3
"""Contextual email selection in disposable PostgreSQL; never sends email."""
from pathlib import Path
import runpy, unittest
base = runpy.run_path(str(Path(__file__).with_name('test-audit-database.py')))
connect, fixture = base['connect'], base['fixture']

class OnboardingContext(unittest.TestCase):
 @classmethod
 def setUpClass(cls): base['bootstrap']()
 def setUp(self):
  with connect() as db:
   db.execute("update onboarding_email_campaign set enabled=true, launched_at=now()-interval '1 year', quiet_until=null, relaunch_starts_at=null")
 def user(self):
  user, ac, book, page = fixture()
  with connect() as db:
   db.execute('update auth.users set email_confirmed_at=now() where id=%s',(user,))
   db.execute("update profile set created_at=now()-interval '20 days', is_admin=false, onboarding_opt_out=false, preferences='{}' where id=%s",(user,))
  return user, ac, book, page
 def candidate(self, user, ignore=None):
  with connect() as db:
   row=db.execute('select stage,next_step,reader_status from onboarding_email_candidates(false,%s) where user_id=%s',(ignore,user)).fetchone()
   return row
 def test_only_confirmed_matching_accounts_and_not_opted_out_or_suppressed(self):
  user, ac, book, page=self.user()
  with connect() as db: db.execute('delete from aircraft where id=%s',(ac,))
  self.assertEqual(self.candidate(user)[0],'aircraft')
  for statement in ["update auth.users set email_confirmed_at=null where id=%s", "update auth.users set email='different@example.org' where id=%s"]:
   with connect() as db:
    db.execute(statement,(user,))
    if statement.startswith('update auth.users set email='): db.execute('update profile set email=%s where id=%s',(f'{user}@test.invalid',user))
   self.assertIsNone(self.candidate(user))
   with connect() as db: db.execute('update auth.users set email_confirmed_at=now(),email=%s where id=%s',(f'{user}@test.invalid',user))
  for opted_out, admin in [(True,False),(False,True)]:
   with connect() as db: db.execute('update profile set onboarding_opt_out=%s,is_admin=%s where id=%s',(opted_out,admin,user))
   self.assertIsNone(self.candidate(user))
   with connect() as db: db.execute('update profile set onboarding_opt_out=false,is_admin=false where id=%s',(user,))
  with connect() as db: db.execute('update profile set onboarding_suppressed_at=now() where id=%s',(user,))
  self.assertIsNone(self.candidate(user))
 def test_product_cooldown_quiet_period_and_claim_revalidation(self):
  user, ac, book, page=self.user()
  with connect() as db: db.execute('delete from aircraft where id=%s',(ac,))
  with connect() as db: db.execute("update profile set last_product_email_at=now()-interval '6 days' where id=%s",(user,))
  self.assertIsNone(self.candidate(user))
  with connect() as db: db.execute("update profile set last_product_email_at=now()-interval '8 days' where id=%s",(user,))
  self.assertEqual(self.candidate(user)[0],'aircraft')
  with connect() as db: db.execute("update onboarding_email_campaign set quiet_until=now()+interval '1 day'")
  self.assertIsNone(self.candidate(user))
  with connect() as db:
   db.execute('update onboarding_email_campaign set quiet_until=null')
   claim=db.execute("insert into onboarding_email_log(user_id,stage) values(%s,'aircraft') returning id",(user,)).fetchone()[0]
  self.assertIsNone(self.candidate(user))
  self.assertEqual(self.candidate(user,claim)[0],'aircraft')
  with connect() as db: db.execute("insert into aircraft(owner_id,tail_number) values(%s,'NCONTEXT')",(user,))
  self.assertIsNone(self.candidate(user,claim),'progress after the claim exits the email')
 def test_failed_page_guidance_waiting_allowance_and_review_age(self):
  user, ac, book, page=self.user()
  with connect() as db:
   db.execute("update page set extraction_status='failed',created_at=now()-interval '2 days' where id=%s",(page,))
  self.assertEqual(self.candidate(user),('extract','extract','failed'))
  for status in ['queued','processing','waiting_allowance']:
   with connect() as db: db.execute('update page set extraction_status=%s where id=%s',(status,page))
   self.assertIsNone(self.candidate(user),'automatic reading must not prompt duplicate work')
  with connect() as db:
   db.execute("update page set extraction_status='extracted' where id=%s",(page,))
   db.execute("insert into log_entry(aircraft_id,logbook_id,page_id,description) values(%s,%s,%s,'annual')",(ac,book,page))
  self.assertIsNone(self.candidate(user),'do not nag immediately after extraction')
  with connect() as db:
   db.execute('alter table page disable trigger user')
   db.execute("update page set updated_at=now()-interval '2 days' where id=%s",(page,))
   db.execute('alter table page enable trigger user')
  self.assertEqual(self.candidate(user)[0],'review')
  with connect() as db: db.execute('update log_entry set owner_confirmed=true where page_id=%s',(page,))
  self.assertEqual(self.candidate(user)[0],'success','reviewed owners receive no setup nag')
 def test_one_finite_relaunch_after_prior_catchup(self):
  user, ac, book, page=self.user()
  with connect() as db:
   db.execute('delete from aircraft where id=%s',(ac,))
   db.execute("insert into onboarding_email_log(user_id,stage,is_catchup,sent_at) values(%s,'aircraft',true,now()-interval '10 days')",(user,))
  self.assertIsNone(self.candidate(user),'relaunch is disabled by default')
  with connect() as db: db.execute("update onboarding_email_campaign set relaunch_starts_at=now()-interval '1 day'")
  self.assertEqual(self.candidate(user)[:2],('relaunch','aircraft'))
  with connect() as db: db.execute("update onboarding_email_campaign set relaunch_starts_at=now()-interval '15 days'")
  self.assertIsNone(self.candidate(user),'window expires after fourteen days')
  with connect() as db:
   db.execute("update onboarding_email_campaign set relaunch_starts_at=now()-interval '1 day'")
   db.execute("insert into onboarding_email_log(user_id,stage,sent_at) values(%s,'relaunch',now()-interval '4 days')",(user,))
  self.assertIsNone(self.candidate(user),'no second relaunch after the cooldown')
 def test_age_demo_and_uncertain_send_guards(self):
  user, ac, book, page=self.user()
  with connect() as db:
   db.execute('delete from aircraft where id=%s',(ac,))
   db.execute("update profile set created_at=now()-interval '2 hours' where id=%s",(user,))
  self.assertIsNone(self.candidate(user))
  with connect() as db: db.execute("update profile set created_at=now()-interval '25 hours' where id=%s",(user,))
  self.assertEqual(self.candidate(user)[0],'aircraft')
  with connect() as db:
   db.execute("insert into aircraft(owner_id,tail_number,is_demo) values(%s,'NDEMO',true)",(user,))
  self.assertEqual(self.candidate(user)[0],'aircraft','demo aircraft is not owner setup progress')
  with connect() as db:
   claim=db.execute("insert into onboarding_email_log(user_id,stage,claimed_at) values(%s,'review',now()-interval '10 days') returning id",(user,)).fetchone()[0]
  self.assertIsNone(self.candidate(user),'an unresolved send is held even after three days')
  self.assertEqual(self.candidate(user,claim)[0],'aircraft','only the explicitly rechecked claim is ignored')
 def test_service_only_controls_and_candidate_execution(self):
  with connect() as db:
   # The generic audit bootstrap grants broad test-fixture rights; restore real profile grants.
   db.execute("revoke update on profile from authenticated; grant update(full_name,cert_number,preferences,onboarding_opt_out,heard_about,time_zone) on profile to authenticated")
   for column in ['last_product_email_at','onboarding_suppressed_at']:
    self.assertFalse(db.execute("select has_column_privilege('authenticated','profile',%s,'UPDATE')",(column,)).fetchone()[0])
   self.assertFalse(db.execute("select has_function_privilege('authenticated','onboarding_email_candidates(boolean,uuid)','EXECUTE')").fetchone()[0])
   db.execute('set local role service_role')
   db.execute('select count(*) from onboarding_email_candidates()').fetchone()
 def test_existing_lifecycle_sql_contract(self):
  with connect() as db:
   db.execute("select set_config('request.jwt.claim.sub','01970000-0000-4000-a000-00000000000a',false)")
   db.execute((Path(__file__).resolve().parents[1]/'supabase/tests/onboarding-stages.sql').read_text())

if __name__=='__main__': unittest.main(verbosity=2)
