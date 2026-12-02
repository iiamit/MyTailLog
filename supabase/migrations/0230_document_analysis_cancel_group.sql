-- Cancel and retry never change a reading group, even when an older client sends a document selection.
create or replace function queue_document_analysis(p_document uuid,p_documents uuid[] default null,p_action text default 'start',p_base_revision integer default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare d document; a document_analysis; ids uuid[]; snapshot jsonb;
begin
 select * into d from document where id=p_document for update;
 if not found or not can_edit_aircraft(d.aircraft_id) then raise exception 'Document not editable' using errcode='42501'; end if;
 perform 1 from aircraft where id=d.aircraft_id for update;
 ids:=coalesce(case when p_action in ('start','reread') then p_documents end,array[p_document]);
 if cardinality(ids) not between 1 and 20 or not p_document=any(ids) or
 (select count(distinct x) from unnest(ids)x)<>cardinality(ids) or
 (select count(*) from document where id=any(ids) and aircraft_id=d.aircraft_id)<>cardinality(ids)
 then raise exception 'Invalid document group' using errcode='22023'; end if;
 select * into a from document_analysis where source_document_id is not null and p_document=any(source_document_ids) order by (source_document_id=p_document) desc limit 1 for update;
 if a.id is not null and (p_documents is null or p_action not in ('start','reread')) then ids:=a.source_document_ids; end if;
 if exists(select 1 from document_analysis x join aircraft_event e on e.analysis_id=x.id where x.source_document_id is not null and x.id is distinct from a.id and x.source_document_ids && ids) then raise exception 'An overlapping group already has reviewed history; keep its existing grouping' using errcode='22023'; end if;
 update document_analysis set state='cancelled',source_document_id=null,lease_token=null,processing_until=null,error='Sources regrouped for review'
 where source_document_id is not null and id is distinct from a.id and source_document_ids && ids;
 if a.id is not null and ids is distinct from a.source_document_ids and p_documents is not null and p_action in ('start','reread') then
  if p_base_revision is distinct from a.revision then raise exception 'Analysis changed; reload before regrouping' using errcode='40001'; end if;
  p_action:='reread';
 end if;
 select jsonb_agg(jsonb_build_object('id',x.id,'title',x.title,'file_name',x.file_name,'mime_type',x.mime_type,'size_bytes',x.size_bytes,'storage_path',x.storage_path,'document_date',x.document_date,'updated_at',x.updated_at) order by array_position(ids,x.id)) into snapshot from document x where id=any(ids);

 if coalesce(p_action,'') not in ('start','reread','retry','cancel') then raise exception 'Invalid analysis action' using errcode='22023'; end if;
 if a.id is null then
  if coalesce(p_action,'') not in ('start','reread') then raise exception 'Analysis missing' using errcode='22023'; end if;
  insert into document_analysis(aircraft_id,source_document_id,source_document_ids,source_snapshot,created_by)
   values(d.aircraft_id,p_document,ids,snapshot,auth.uid()) returning * into a;
 elsif p_action<>'start' or a.state='cancelled' then
  if p_base_revision is distinct from a.revision then raise exception 'Analysis changed; reload before retrying' using errcode='40001'; end if;
  if p_action='retry' and a.state<>'failed' then raise exception 'Only failed analysis can retry' using errcode='22023'; end if;
  update document_analysis set revision=revision+1,state=case when p_action='cancel' then 'cancelled' else 'queued' end,created_by=auth.uid(),
    lease_token=null,processing_until=null,attempts=0,next_try_at=now(),error=null,
    source_document_ids=case when p_action='reread' then ids else source_document_ids end,
    source_snapshot=case when p_action='reread' then snapshot else source_snapshot end,
    result=case when p_action='reread' then null else result end,source_hash=case when p_action='reread' then null else source_hash end,
    reviewed_findings=case when p_action='reread' then '{}'::jsonb else reviewed_findings end
   where id=a.id returning * into a;
 end if;
 return to_jsonb(a);
end $$;

-- Keep the accepted source fingerprint even after a newer read replaces the analysis result.
create or replace function review_document_analysis(p_id uuid,p_revision integer,p_reviews jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare a document_analysis; r jsonb; f jsonb; ev jsonb; effect jsonb; evidence jsonb; citation jsonb; citations jsonb; kind text; event_id uuid; component_id uuid; c component; event_day date; mapped jsonb;
begin
 select * into a from document_analysis where id=p_id for update;
 if not found or not can_edit_aircraft(a.aircraft_id) then raise exception 'Analysis not editable' using errcode='42501'; end if;
 if p_revision is distinct from a.revision or a.state<>'ready' then raise exception 'Analysis changed; reload before reviewing' using errcode='40001'; end if;
 if exists(select 1 from jsonb_array_elements(a.source_snapshot) snap left join document d on d.id=(snap->>'id')::uuid and d.aircraft_id=a.aircraft_id where d.id is null or d.storage_path is distinct from snap->>'storage_path' or d.mime_type is distinct from snap->>'mime_type' or d.size_bytes is distinct from (snap->>'size_bytes')::bigint) then raise exception 'Source changed; re-read before review' using errcode='40001'; end if;
 if jsonb_typeof(p_reviews) is distinct from 'array' or jsonb_array_length(p_reviews) not between 1 and 200 then raise exception 'Invalid reviews' using errcode='22023'; end if;
 for r in select value from jsonb_array_elements(p_reviews) loop
  select value into f from jsonb_array_elements(a.result->'findings') where value->>'id'=r->>'finding_id';
  if f is null or coalesce(r->>'decision','') not in ('accept','dismiss') then raise exception 'Unknown finding or decision' using errcode='22023'; end if;
  if a.reviewed_findings ? (r->>'finding_id') then continue; end if;
  event_id:=null;
  if r->>'decision'='accept' then
   select id into event_id from aircraft_event where analysis_id=a.id and finding_id=f->>'id';
   if event_id is not null then
    a.reviewed_findings:=a.reviewed_findings||jsonb_build_object(f->>'id',jsonb_build_object('decision','accept','event_id',event_id));
    continue;
   end if;
   ev:=r->'event'; effect:=r->'component_effect';
   kind:=case f->>'kind' when 'installation' then 'equipment_install' when 'removal' then 'equipment_remove' when 'replacement' then 'alteration' when 'major_repair' then 'repair' when 'major_alteration' then 'alteration' else f->>'kind' end;
   kind:=coalesce(ev->>'kind',kind);
   if coalesce(kind,'') not in ('alteration','repair','equipment_install','equipment_remove','reference') then raise exception 'Finding kind mismatch' using errcode='22023'; end if;
   event_day:=(case when ev ? 'event_date' then nullif(ev->>'event_date','') else coalesce(f->>'event_date',f->>'date') end)::date;

   citations:='[]';
   for evidence in select value from jsonb_array_elements(coalesce(f->'citations',f->'evidence','[]')) loop
    if coalesce((evidence->>'page')::integer,0)<1 or length(coalesce(evidence->>'quote',''))=0 then raise exception 'Invalid evidence' using errcode='22023'; end if;
    if evidence ? 'document_id' then
     citation:=evidence;
    elsif a.result ? 'source_pages' then
     mapped:=a.result->'source_pages'->((evidence->>'page')::integer-1);
     citation:=jsonb_build_object('document_id',mapped->>'document_id','page',mapped->'page','quote',evidence->>'quote');
    else citation:=jsonb_build_object('document_id',a.source_document_id,'page',evidence->'page','quote',evidence->>'quote'); end if;
    if (citation->>'document_id')::uuid is null or not (citation->>'document_id')::uuid=any(a.source_document_ids) or coalesce((citation->>'page')::integer,0)<1 then raise exception 'Invalid source citation' using errcode='22023'; end if;
    citations:=citations||jsonb_build_array(citation);
   end loop;
   if jsonb_array_length(citations)=0 then raise exception 'Evidence required' using errcode='22023'; end if;
   if ev->>'log_entry_id' is not null and not exists(select 1 from log_entry where id=(ev->>'log_entry_id')::uuid and aircraft_id=a.aircraft_id) then raise exception 'Entry belongs to another aircraft' using errcode='42501'; end if;
   component_id:=null;
   if effect is not null and effect<>'null'::jsonb then
    if event_day is null then raise exception 'Component changes require a reviewed date' using errcode='22023'; end if;
    if kind='reference' or coalesce(effect->>'action','') not in ('install','remove') then raise exception 'Invalid component effect' using errcode='22023'; end if;
    component_id:=(effect->>'component_id')::uuid;
    if component_id is not null then
     select * into c from component where id=component_id and aircraft_id=a.aircraft_id for update;
     if not found then raise exception 'Component belongs to another aircraft' using errcode='42501'; end if;
     if c.updated_at is distinct from (effect->>'expected_updated_at')::timestamptz or event_day<greatest(c.install_date,c.removal_date) then raise exception 'Component has newer history; record this event without changing installed equipment' using errcode='40001'; end if;
     update component set is_installed=(effect->>'action'='install'),install_date=case when effect->>'action'='install' then event_day else install_date end,removal_date=case when effect->>'action'='remove' then event_day else null end where id=component_id;
     if effect->>'action'='remove' then
      update ad_compliance set status='not_applicable',reason='Equipment removed: '||c.name,status_changed_on=event_day,next_due_date=null,next_due_hours=null where ad_compliance.component_id=c.id and aircraft_id=a.aircraft_id and status in ('open','complied','previously_complied');
     end if;
    else
     if effect->>'action' is distinct from 'install' or length(coalesce(effect->>'name',''))=0 or coalesce(effect->>'component_kind','') not in ('engine','propeller','accessory','equipment') then raise exception 'New component requires name and explicit kind' using errcode='22023'; end if;
     insert into component(aircraft_id,name,make,model,part_number,serial_number,component_kind,category,install_date,is_installed) values(a.aircraft_id,effect->>'name',effect->>'make',effect->>'model',effect->>'part_number',effect->>'serial_number',effect->>'component_kind',effect->>'category',event_day,true) returning id into component_id;
    end if;
   end if;
   insert into aircraft_event(aircraft_id,analysis_id,analysis_revision,finding_id,source_document_id,source_document_ids,source_snapshot,event_kind,event_date,title,description,citations,linked_entry_id,component_id,ai_model,ai_prompt_version,reviewed_by)
    values(a.aircraft_id,a.id,a.revision,f->>'id',a.source_document_id,a.source_document_ids,(select jsonb_agg(snap||jsonb_build_object('analysis_source_hash',a.source_hash,'analysis_revision',a.revision,'original_document_id',snap->>'id')) from jsonb_array_elements(a.source_snapshot) snap),kind,event_day,coalesce(nullif(ev->>'title',''),f->>'title',f->>'name'),left(ev->>'description',20000),citations,(ev->>'log_entry_id')::uuid,component_id,a.ai_model,a.ai_prompt_version,auth.uid())
    on conflict(analysis_id,finding_id) do update set finding_id=excluded.finding_id returning id into event_id;
  end if;
  a.reviewed_findings:=a.reviewed_findings||jsonb_build_object(r->>'finding_id',jsonb_build_object('decision',r->>'decision','event_id',event_id,'reviewed_by',auth.uid(),'reviewed_at',now()));
 end loop;
 update document_analysis set reviewed_findings=a.reviewed_findings where id=a.id returning * into a;
 return to_jsonb(a);
end $$;
