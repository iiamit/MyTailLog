-- Rollback-only reader recovery/claim regression against the complete migrated schema.
begin;
insert into auth.users(id,email) values ('02390000-0000-4000-a000-000000000001','reader-owner@example.test');
insert into aircraft(id,owner_id,tail_number) values
 ('02390000-0000-4000-b000-000000000001','02390000-0000-4000-a000-000000000001','N239QA');
insert into logbook(id,aircraft_id,type) values
 ('02390000-0000-4000-c000-000000000001','02390000-0000-4000-b000-000000000001','engine');
create temporary table reader_fixture as
 select i,md5('reader-batch-'||i)::uuid as batch,md5('reader-page-'||i)::uuid as page
 from generate_series(1,10100) i;
insert into scan_batch(id,aircraft_id,created_by,logbook_id,source,expected_pages)
 select batch,'02390000-0000-4000-b000-000000000001','02390000-0000-4000-a000-000000000001','02390000-0000-4000-c000-000000000001','web_upload',1 from reader_fixture;
-- 94 one-page uploads, 10,000 parked batches and six incomplete uploads.
insert into page(id,aircraft_id,logbook_id,storage_path,batch_id,extraction_status,read_after)
 select page,'02390000-0000-4000-b000-000000000001','02390000-0000-4000-c000-000000000001',
 '02390000-0000-4000-b000-000000000001/reader/'||page||'.jpg',batch,'waiting_allowance',now()+interval '1 day'
 from reader_fixture where i<=10094;
analyze scan_batch;
analyze page;
-- Keep the plan visible in test evidence: a single database query, never 10,000 API round trips.
explain (analyze,buffers) select * from ready_reading_batch_notices();
do $$ declare cutoff int; b record; n int := 0; begin
 assert not exists(select 1 from ready_reading_batch_notices()),'parked/incomplete batches admitted to recovery';
 -- Replay the observed 37 / 35 / 22 completions across three allowance windows.
 foreach cutoff in array array[37,72,94] loop
   update page p set extraction_status='extracted' from reader_fixture f where p.id=f.page and f.i<=cutoff;
   assert (select count(*) from ready_reading_batch_notices())=cutoff-n,'completed cohort missing or parked batch leaked';
   for b in select r.id from ready_reading_batch_notices() r loop
     assert begin_reading_batch_notice(b.id),'ready notice not claimed';
     assert not begin_reading_batch_notice(b.id),'notice claimed twice without waiting';
     update scan_batch set notified_at=now(),notice_retry_at=null where id=b.id;
   end loop;
   n:=cutoff;
   assert not exists(select 1 from ready_reading_batch_notices()),'recovery did not drain';
 end loop;
 assert (select count(*) from notification where aircraft_id='02390000-0000-4000-b000-000000000001' and kind='reading_done')=94,'missing or duplicated inbox notice';
 assert not exists(select 1 from scan_batch batches join reader_fixture f on f.batch=batches.id where f.i>94 and (batches.notice_attempts<>0 or batches.completed_at is not null)),
   'parked/incomplete batches were touched';
end $$;

-- Delivery failures back off durably even when a process dies before catching the failure.
do $$ declare b uuid; wait_seconds int; begin
 select batch into b from reader_fixture where i=95;
 update page set extraction_status='extracted' where batch_id=b;
 foreach wait_seconds in array array[300,600,1200,2400,3600,3600] loop
   update scan_batch set notice_retry_at=now()-interval '1 second' where id=b;
   assert begin_reading_batch_notice(b),'due push not retryable';
   assert (select extract(epoch from notice_retry_at-now())::int from scan_batch where id=b)=wait_seconds,'incorrect delivery backoff';
   assert not begin_reading_batch_notice(b),'failed push retried immediately';
   assert not exists(select 1 from ready_reading_batch_notices() where id=b),'backed-off batch leaked into poller';
 end loop;
 assert (select count(*) from notification where payload->>'batchId'=b::text)=1,'delivery retry duplicated inbox';
 update scan_batch set notified_at=now(),notice_retry_at=null where id=b;
 assert not begin_reading_batch_notice(b),'already delivered batch retried';
end $$;

-- Old one-argument RPC is retained; only service workers may claim pages.
do $$ begin
 assert not has_function_privilege('anon','claim_reading_pages(integer,boolean)','execute');
 assert not has_function_privilege('authenticated','claim_reading_pages(integer,boolean)','execute');
 assert not has_function_privilege('authenticated','begin_reading_batch_notice(uuid)','execute');
 assert not has_function_privilege('authenticated','reader_queue_priority()','execute');
end $$;
-- Isolate claim fixtures from any earlier migration test's queued rows.
update page set extraction_status='pending' where extraction_status in ('queued','processing');
update page set extraction_status='queued',read_after=null where id=(select page from reader_fixture where i=96);
set local role service_role;
do $$ declare p page; pending_page page; proposal_kind text; old_token uuid; started timestamptz:=clock_timestamp(); begin
 select * into p from claim_reading_pages(1,true);
 assert p.id is not null and p.read_lease_token is not null,'fenced claim missing';
 old_token:=p.read_lease_token;
 assert not exists(select 1 from claim_reading_pages(1,true)),'fresh claim reclaimed';
 -- A user starts rereading before the old provider returns: NULL must reject an old token too.
 update page set extraction_status='pending' where id=p.id;
 assert (select read_lease_token is null from page where id=p.id),'reread retained old generation';
 begin
   perform replace_page_extraction(p.id,started,'[]',jsonb_build_object('reader_lease_token',old_token,'ocr_text','stale'));
   raise exception 'old reader published after NULL reset';
 exception when sqlstate 'PT409' then null; end;
 update page set extraction_status='queued' where id=p.id;
 select * into p from claim_reading_pages(1,true);
 assert p.read_lease_token is distinct from old_token,'new read reused generation';
 begin
   perform replace_page_extraction(p.id,started,'[]',jsonb_build_object('reader_lease_token',old_token,'ocr_text','stale'));
   raise exception 'old reader published over new claim';
 exception when sqlstate 'PT409' then null; end;
 -- Late failure cleanup is fenced by token and cannot change the new claim.
 update page set extraction_status='failed' where id=p.id and read_lease_token=old_token;
 assert (select extraction_status='processing' from page where id=p.id),'late failure replaced new claim';
 -- Applied document review survives both stale and successful reads.
 insert into scanned_document(aircraft_id,page_id,doc_type,extracted,summary,applied)
 values(p.aircraft_id,p.id,'other','{"reviewed":true}','Reviewed',true);
 update page set review_status='confirmed' where id=p.id;
 perform replace_page_extraction(p.id,clock_timestamp(),'[]',jsonb_build_object('reader_lease_token',p.read_lease_token,
   'ocr_text','new','scanned_document','{"doc_type":"other","extracted":{"new":true},"summary":"unreviewed"}'::jsonb));
 assert (select applied and extracted='{"reviewed":true}'::jsonb from scanned_document where page_id=p.id),'reread overwrote applied document';
 assert (select extraction_status='extracted' and ocr_text='new' from page where id=p.id),'fresh result not committed';
 assert (select review_status='confirmed' from page where id=p.id),'applied document reread reset review';
 -- Both inserted and updated pending proposals must re-enter native review,
 -- even when the page was confirmed and there are no identity suggestions.
 pending_page.id := md5('reader-page-97')::uuid;
 foreach proposal_kind in array array['weight_balance','ad_report'] loop
   update page set extraction_status='queued',review_status='confirmed' where id=pending_page.id;
   select * into pending_page from claim_reading_pages(1,true);
   assert pending_page.id is not null,'pending document fixture not claimed';
   perform replace_page_extraction(pending_page.id,clock_timestamp(),'[]',jsonb_build_object(
     'reader_lease_token',pending_page.read_lease_token,'needs_look',true,'identity_suggestions','[]'::jsonb,
     'scanned_document',jsonb_build_object('doc_type',proposal_kind,'extracted','{}'::jsonb,'summary','Awaiting review')));
   assert (select review_status='unreviewed' and needs_look from page where id=pending_page.id),'pending proposal hidden from native review';
   assert (select not applied and doc_type=proposal_kind from scanned_document where page_id=pending_page.id),'pending proposal not saved';
 end loop;
 -- A cancellation delay also invalidates its generation before it is eligible again.
 update page set extraction_status='waiting_allowance',read_after=now()+interval '5 minutes' where id=p.id;
 assert (select read_lease_token is null from page where id=p.id),'deferred work retained cancelled generation';
 begin
   perform replace_page_extraction(p.id,clock_timestamp(),'[]',jsonb_build_object('reader_lease_token',p.read_lease_token));
   raise exception 'cancelled worker published during delay';
 exception when sqlstate 'PT409' then null; end;
 assert not exists(select 1 from claim_reading_pages(1,true)),'future retry claimed immediately';
 update page set extraction_status='queued' where id=p.id;
 select * into p from claim_reading_pages(1);
 assert p.id is not null and p.read_lease_token is null,'old deployed worker is no longer compatible';
end $$;
reset role;
rollback;
