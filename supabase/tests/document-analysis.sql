begin;
insert into auth.users(id,email) values('02290000-0000-4000-a000-000000000001','history-owner@example.test'),('02290000-0000-4000-a000-000000000002','history-stranger@example.test');
insert into aircraft(id,owner_id,tail_number) values('02290000-0000-4000-b000-000000000001','02290000-0000-4000-a000-000000000001','N229A');
insert into document(id,aircraft_id,type,title,storage_path,mime_type) values('02290000-0000-4000-c000-000000000001','02290000-0000-4000-b000-000000000001','other','337','02290000-0000-4000-b000-000000000001/documents/337.pdf','application/pdf');
set local role authenticated;
set local request.jwt.claims='{"sub":"02290000-0000-4000-a000-000000000002","email":"history-stranger@example.test"}';
do $$ begin
 perform queue_document_analysis('02290000-0000-4000-c000-000000000001');
 raise exception 'Stranger queued analysis';
exception when insufficient_privilege then null; end $$;
set local request.jwt.claims='{"sub":"02290000-0000-4000-a000-000000000001","email":"history-owner@example.test"}';
do $$ begin perform queue_document_analysis('02290000-0000-4000-c000-000000000001'); end $$;
do $$ begin
 perform claim_document_analysis((select id from document_analysis limit 1),1);
 raise exception 'Client claimed analysis';
exception when insufficient_privilege then null; end $$;
reset role;
set local role service_role;
do $$ declare a jsonb; begin
 a:=claim_document_analysis((select id from document_analysis limit 1),1);
 assert a->>'state'='processing';
 assert claim_document_analysis((a->>'id')::uuid,1) is null,'double claim';
 perform complete_document_analysis((a->>'id')::uuid,1,(a->>'lease_token')::uuid,
 '{"findings":[{"id":"repair1","kind":"repair","event_date":"2001-02-03","title":"Structural repair","citations":[{"document_id":"02290000-0000-4000-c000-000000000001","page":1,"quote":"Repaired skin"}]}]}',repeat('a',64));
end $$;
reset role;
insert into component(id,aircraft_id,name,install_date) values('02290000-0000-4000-d000-000000000001','02290000-0000-4000-b000-000000000001','Installed pump','2010-01-01');
set local role authenticated;
do $$ declare a document_analysis; begin
 select * into a from document_analysis limit 1;
 begin
  perform review_document_analysis(a.id,1,'[{"finding_id":"fabricated","decision":"accept"}]');
  raise exception 'Fabricated finding accepted';
 exception when invalid_parameter_value then null; end;
 begin
  perform review_document_analysis(a.id,1,jsonb_build_array(jsonb_build_object('finding_id','repair1','decision','accept','component_effect',jsonb_build_object('action','remove','component_id','02290000-0000-4000-d000-000000000001','expected_updated_at',(select updated_at from component where id='02290000-0000-4000-d000-000000000001')))));
  raise exception 'Historical observation overwrote newer installed state';
 exception when serialization_failure then null; end;
 assert (select is_installed and install_date='2010-01-01' from component where id='02290000-0000-4000-d000-000000000001'),'failed review changed equipment';
 assert not exists(select 1 from aircraft_event),'failed review published history';
 perform review_document_analysis(a.id,1,'[{"finding_id":"repair1","decision":"accept","event":{"title":"Reviewed repair","citations":[{"quote":"fabricated"}]}}]');
 perform review_document_analysis(a.id,1,'[{"finding_id":"repair1","decision":"accept"}]');
 assert (select count(*) from aircraft_event)=1,'duplicate acceptance';
 assert (select citations->0->>'quote' from aircraft_event)='Repaired skin','caller forged evidence';
 perform queue_document_analysis(a.source_document_id,null,'reread',1);
 assert (select count(*) from aircraft_event)=1,'reread lost history';
 assert (select source_snapshot->0->>'analysis_source_hash' from aircraft_event)=repeat('a',64),'reread lost original byte fingerprint';
 assert (select source_snapshot->0->>'analysis_revision' from aircraft_event)='1';
 begin
  perform review_document_analysis(a.id,1,'[{"finding_id":"repair1","decision":"dismiss"}]');
  raise exception 'Stale review accepted';
 exception when serialization_failure then null; end;
end $$;
reset role;
set local role service_role;
do $$ declare a jsonb; begin
 a:=claim_document_analysis((select id from document_analysis where source_document_id='02290000-0000-4000-c000-000000000001'),2);
 perform queue_document_analysis('02290000-0000-4000-c000-000000000001',null,'cancel',2);
 assert complete_document_analysis((a->>'id')::uuid,2,(a->>'lease_token')::uuid,'{"findings":[]}',repeat('b',64)) is null,'cancelled worker wrote result';
end $$;
reset role;
delete from document where id='02290000-0000-4000-c000-000000000001';
do $$ begin
 assert (select state from document_analysis)='cancelled';
 assert (select count(*) from aircraft_event)=1;
 assert (select source_document_id from aircraft_event) is null;
 assert (select source_snapshot->0->>'title' from aircraft_event)='337';
end $$;
insert into document(id,aircraft_id,type,title,storage_path,mime_type) values
 ('02290000-0000-4000-c000-000000000002','02290000-0000-4000-b000-000000000001','other','337 front','02290000-0000-4000-b000-000000000001/documents/front.pdf','application/pdf'),
 ('02290000-0000-4000-c000-000000000003','02290000-0000-4000-b000-000000000001','other','337 back','02290000-0000-4000-b000-000000000001/documents/back.pdf','application/pdf');
set local role authenticated;
do $$ declare a jsonb; begin
 perform queue_document_analysis('02290000-0000-4000-c000-000000000002');
 perform queue_document_analysis('02290000-0000-4000-c000-000000000003');
 a:=queue_document_analysis('02290000-0000-4000-c000-000000000002',array['02290000-0000-4000-c000-000000000002','02290000-0000-4000-c000-000000000003']::uuid[],'reread',1);
 assert a->>'revision'='2';
 assert jsonb_array_length(a->'source_document_ids')=2;
 assert queue_document_analysis('02290000-0000-4000-c000-000000000003')->>'id'=a->>'id','secondary source lost group';
 assert (select count(*) from document_analysis where source_document_id='02290000-0000-4000-c000-000000000003')=0,'standalone job remained active';
 a:=queue_document_analysis('02290000-0000-4000-c000-000000000002',array['02290000-0000-4000-c000-000000000002']::uuid[],'cancel',2);
 assert a->>'state'='cancelled','group cancel silently requeued a read';
 assert jsonb_array_length(a->'source_document_ids')=2,'cancel dropped continuation files';
 a:=queue_document_analysis('02290000-0000-4000-c000-000000000003',null,'start',3);
 assert a->>'state'='queued';
 assert jsonb_array_length(a->'source_document_ids')=2,'resume dropped continuation files';
end $$;
reset role;
set local role service_role;
do $$ declare a jsonb; begin
 a:=claim_document_analysis((select id from document_analysis where source_document_id='02290000-0000-4000-c000-000000000002'),4);
 perform complete_document_analysis((a->>'id')::uuid,4,(a->>'lease_token')::uuid,
 '{"findings":[{"id":"install1","kind":"equipment_install","event_date":"2026-01-02","title":"Vacuum pump installed","citations":[{"document_id":"02290000-0000-4000-c000-000000000002","page":1,"quote":"Installed replacement vacuum pump"}]},{"id":"old-removal","kind":"equipment_remove","event_date":"2001-01-01","title":"Old pump removal","citations":[{"document_id":"02290000-0000-4000-c000-000000000002","page":1,"quote":"Removed old pump"}]}]}',repeat('c',64));
end $$;
reset role;
set local role authenticated;
do $$ declare a document_analysis; r jsonb; begin
 select * into a from document_analysis where source_document_id='02290000-0000-4000-c000-000000000002';
 r:='{"finding_id":"install1","decision":"accept","event":{"event_date":"2026-01-02"},"component_effect":{"action":"install","name":"Vacuum pump","component_kind":"accessory","category":"engine","make":"Test manufacturer","model":"211CC","part_number":"211CC","serial_number":"337-TEST-SN"}}';
 begin
  perform review_document_analysis(a.id,4,jsonb_build_array(jsonb_set(r,'{event}','{"event_date":null}')));
  raise exception 'Undated equipment effect applied';
 exception when invalid_parameter_value then null; end;
 begin
  perform review_document_analysis(a.id,4,jsonb_build_array(r,jsonb_build_object('finding_id','old-removal','decision','accept','component_effect',jsonb_build_object('action','remove','component_id','02290000-0000-4000-d000-000000000001','expected_updated_at',(select updated_at from component where id='02290000-0000-4000-d000-000000000001')))));
  raise exception 'Mixed batch overwrote newer state';
 exception when serialization_failure then null; end;
 assert not exists(select 1 from component where serial_number='337-TEST-SN'),'failed batch left new equipment';
 assert not exists(select 1 from aircraft_event where analysis_id=a.id),'failed batch left accepted history';
 assert (select is_installed and install_date='2010-01-01' from component where id='02290000-0000-4000-d000-000000000001'),'failed batch changed installed equipment';
 perform review_document_analysis(a.id,4,jsonb_build_array(r));
 assert exists(select 1 from component where serial_number='337-TEST-SN' and name='Vacuum pump' and component_kind='accessory' and category='engine' and install_date='2026-01-02' and is_installed),'explicit accessory installation was not applied';
 assert exists(select 1 from aircraft_event e join component c on c.id=e.component_id where e.analysis_id=a.id and c.serial_number='337-TEST-SN'),'review lost equipment provenance';
end $$;
reset role;
rollback;
