-- TGS003 GO01, disposable-only overlay. Ordinary queue semantics retained.
begin;
set local role ske_owner;
set local search_path=pg_catalog,knowledge;
create table knowledge.correction_intents(
 id uuid primary key default gen_random_uuid(),predecessor_id uuid not null references knowledge.revision_lineage(version_id),
 canonical_key text not null,source_id uuid not null,rights_id uuid not null,expected_hash text not null check(expected_hash ~ '^[0-9a-f]{64}$'),
 queue_principal name not null,author_session name not null default session_user check(author_session=session_user),
 reason text not null check(length(btrim(reason)) between 1 and 1000),
 created_at timestamptz not null default clock_timestamp(),
 foreign key(source_id,rights_id) references knowledge.source_rights(source_id,id),
 unique(predecessor_id,expected_hash)
);
alter table knowledge.correction_intents enable row level security;
alter table knowledge.correction_intents force row level security;
create policy correction_ingest_read on knowledge.correction_intents for select to ske_ingest using(true);
create policy correction_ingest_insert on knowledge.correction_intents for insert to ske_ingest with check(author_session=session_user);
create policy correction_queue_read on knowledge.correction_intents for select to ske_queue using(queue_principal=session_user);
grant select,insert on knowledge.correction_intents to ske_ingest;
grant select on knowledge.correction_intents to ske_queue;
alter table knowledge.acquisition_jobs add column correction_id uuid unique references knowledge.correction_intents;
alter table knowledge.acquisition_candidates add column correction_id uuid unique references knowledge.correction_intents;
alter table knowledge.acquisition_candidates drop constraint acquisition_candidates_canonical_key_key;
create unique index ske_initial_candidate_key on knowledge.acquisition_candidates(canonical_key) where correction_id is null;
create index ske_candidate_key_history on knowledge.acquisition_candidates(canonical_key);
create function knowledge.guard_correction_intent() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_ingest' or new.author_session<>session_user or not knowledge.rights_eligible(new.rights_id,clock_timestamp())
 or not exists(select 1 from knowledge.sources s where s.id=new.source_id and s.uri ~ '^https://example[.]invalid/[a-z0-9/-]{1,160}$')
 or not exists(select 1 from knowledge.revision_lineage l join knowledge.concept_versions v on v.id=l.version_id join knowledge.concepts c on c.id=v.concept_id where v.id=new.predecessor_id and c.canonical_key=new.canonical_key and v.content_hash<>new.expected_hash and knowledge.current_revision(v.id))
 or (select count(*) from knowledge.correction_intents)>=1000 then raise exception 'correction intent denied' using errcode='23514';end if;
 return new;
end $$;
create trigger correction_intent_guard before insert on knowledge.correction_intents for each row execute function knowledge.guard_correction_intent();
create function knowledge.request_correction(p_previous uuid,p_source uuid,p_rights uuid,p_hash text,p_queue name,p_reason text) returns uuid language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare x knowledge.correction_intents;k text;
begin
 perform pg_advisory_xact_lock(74004::bigint);
 select * into x from knowledge.correction_intents where predecessor_id=p_previous and expected_hash=p_hash;
 if found then if x.source_id<>p_source or x.rights_id<>p_rights or x.queue_principal<>p_queue or x.author_session<>session_user or x.reason<>p_reason then raise exception 'correction intent conflict' using errcode='23514';end if;return x.id;end if;
 select c.canonical_key into k from knowledge.concept_versions v join knowledge.concepts c on c.id=v.concept_id where v.id=p_previous;
 insert into knowledge.correction_intents(predecessor_id,canonical_key,source_id,rights_id,expected_hash,queue_principal,reason) values(p_previous,k,p_source,p_rights,p_hash,p_queue,p_reason) returning * into x;return x.id;
end $$;
create function knowledge.correction_job_hash(p_id uuid,p_key text,p_source uuid,p_rights uuid) returns text language sql immutable security invoker set search_path=pg_catalog,knowledge as $$
 select encode(sha256(convert_to(jsonb_build_array('ske-correction-job-v1',p_id::text,p_key,p_source::text,p_rights::text,0)::text,'UTF8')),'hex')
$$;
create or replace function knowledge.guard_queue() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_queue' or new.principal<>session_user or new.paid_cost<>0 then raise exception 'queue role/budget' using errcode='23514'; end if;
 if tg_op='INSERT' then
  if new.correction_id is not null and not exists(select 1 from knowledge.correction_intents i where i.id=new.correction_id and i.queue_principal=session_user and i.canonical_key=new.canonical_key and i.source_id=new.source_id and i.rights_id=new.rights_id) then raise exception 'correction job binding' using errcode='23514';end if;
  if new.attempts<>0 or new.state not in ('queued','quarantined') or new.payload_hash is distinct from (case when new.correction_id is null then knowledge.queue_hash(new.canonical_key,new.source_id,new.rights_id) else knowledge.correction_job_hash(new.correction_id,new.canonical_key,new.source_id,new.rights_id) end) or (new.state='queued' and not knowledge.queue_admitted(new.source_id,new.rights_id)) then raise exception 'invalid queue admission' using errcode='23514'; end if;
 else
  if old.state in ('staged','duplicate','quarantined') then raise exception 'terminal job immutable' using errcode='23514'; end if;
  if new.state='leased' then
   if old.state not in ('queued','retry') or new.attempts<>old.attempts+1 or new.lease_until<=clock_timestamp() or new.lease_until>clock_timestamp()+interval '60 seconds' or new.worker_session<>session_user or not knowledge.queue_admitted(new.source_id,new.rights_id) then raise exception 'invalid lease' using errcode='23514'; end if;
  elsif new.attempts<>old.attempts or new.state not in ('retry','staged','duplicate','quarantined') or (old.state<>'leased' and new.state<>'quarantined') then raise exception 'invalid transition' using errcode='23514';
  elsif new.state in ('staged','duplicate') and (old.lease_until<=clock_timestamp() or not knowledge.queue_admitted(new.source_id,new.rights_id) or not exists(select 1 from knowledge.acquisition_candidates c where c.id=new.candidate_id and c.source_id=new.source_id and c.rights_id=new.rights_id and c.correction_id is not distinct from new.correction_id and (new.state='duplicate' or c.canonical_key=new.canonical_key))) then raise exception 'invalid completion' using errcode='23514';
  end if;
 end if;
 return new;
end $$;
create or replace function knowledge.guard_candidate_insert() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare expected text;
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_queue' or not knowledge.queue_admitted(new.source_id,new.rights_id)
 or not exists(select 1 from knowledge.acquisition_jobs j where j.canonical_key=new.canonical_key and j.source_id=new.source_id and j.rights_id=new.rights_id and j.state='leased' and j.lease_until>clock_timestamp() and j.worker_session=session_user and j.correction_id is not distinct from new.correction_id)
 or new.payload->>'canonicalKey' is distinct from new.canonical_key
 or new.payload->>'domain' is distinct from split_part(new.canonical_key,':',1)
 or new.payload->>'locale' is distinct from 'en-AU' or new.payload->>'jurisdiction' is distinct from 'global' or new.payload->>'context' is distinct from 'general'
 or new.payload->'synthetic' is distinct from 'true'::jsonb or new.payload->'verified' is distinct from 'false'::jsonb or new.payload->'publishable' is distinct from 'false'::jsonb or new.payload->>'state' is distinct from 'proposed'
 then raise exception 'candidate admission' using errcode='23514'; end if;
 if new.correction_id is not null and not exists(select 1 from knowledge.correction_intents i where i.id=new.correction_id and i.queue_principal=session_user and i.canonical_key=new.canonical_key and i.source_id=new.source_id and i.rights_id=new.rights_id and i.expected_hash=new.content_hash) then raise exception 'correction candidate binding' using errcode='23514';end if;
 expected:=encode(sha256(convert_to(knowledge.canonical_candidate_json(new.canonical_key,new.payload->>'domain','en-AU','global','general',new.payload->>'summary',new.payload->'claims',new.payload->>'attribution'),'UTF8')),'hex');
 if new.content_hash is distinct from expected then raise exception 'candidate content integrity' using errcode='23514'; end if;
 return new;
end $$;
create function knowledge.submit_correction(p_intent uuid,p_idempotency text,p_budget numeric default 0) returns knowledge.acquisition_jobs language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare i knowledge.correction_intents;j knowledge.acquisition_jobs;h text;
begin
 if p_budget is distinct from 0 then raise exception 'zero budget' using errcode='23514';end if;
 perform pg_advisory_xact_lock(74005::bigint);
 select * into i from knowledge.correction_intents where id=p_intent and queue_principal=session_user;
 if not found then raise exception 'correction intent unavailable' using errcode='23514';end if;
 h:=knowledge.correction_job_hash(i.id,i.canonical_key,i.source_id,i.rights_id);
 select * into j from knowledge.acquisition_jobs where principal=session_user and (idempotency_key=p_idempotency or correction_id=i.id) limit 1;
 if found then if j.correction_id is distinct from i.id or j.payload_hash<>h or j.idempotency_key<>p_idempotency then raise exception 'correction idempotency conflict' using errcode='23514';end if;return j;end if;
 if (select count(*) from knowledge.acquisition_jobs)>=1000 then raise exception 'queue capacity' using errcode='23514';end if;
 insert into knowledge.acquisition_jobs(idempotency_key,canonical_key,source_id,rights_id,payload_hash,state,correction_id) values(p_idempotency,i.canonical_key,i.source_id,i.rights_id,h,case when knowledge.queue_admitted(i.source_id,i.rights_id) then 'queued' else 'quarantined' end,i.id) returning * into j;return j;
end $$;
create or replace function knowledge.complete_acquisition(p_id uuid,p_token uuid,p jsonb) returns knowledge.acquisition_jobs language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare j knowledge.acquisition_jobs; c knowledge.acquisition_candidates; h text; fp text; a text; proof text; uri text; claim jsonb;
begin
 perform pg_advisory_xact_lock(74005);
 select * into j from knowledge.acquisition_jobs where id=p_id for update;
 if not found or j.state<>'leased' or j.lease_token is distinct from p_token or j.worker_session<>session_user or j.lease_until<=clock_timestamp() then raise exception 'stale lease' using errcode='23514'; end if;
 if not knowledge.queue_admitted(j.source_id,j.rights_id) then return knowledge.fail_acquisition(p_id,p_token,false); end if;
 select r.attribution,s.uri,x.proof_hash into a,uri,proof from knowledge.source_rights r join knowledge.sources s on s.id=r.source_id join knowledge.source_assessments x on x.rights_id=r.id where r.id=j.rights_id;
 if p is null or jsonb_typeof(p)<>'object' or octet_length(p::text)>64000 or (select count(*) from jsonb_object_keys(p))<>12 or not (p ?& array['canonicalKey','domain','locale','jurisdiction','context','summary','claims','attribution','state','verified','publishable','synthetic']) or p->>'canonicalKey' is distinct from j.canonical_key or p->>'domain' is distinct from split_part(j.canonical_key,':',1) or p->>'locale' is distinct from 'en-AU' or p->>'jurisdiction' is distinct from 'global' or p->>'context' is distinct from 'general' or p->>'attribution' is distinct from a or p->'verified' is distinct from 'false'::jsonb or p->'publishable' is distinct from 'false'::jsonb or p->'synthetic' is distinct from 'true'::jsonb or p->>'state' is distinct from 'proposed' or jsonb_typeof(p->'summary') is distinct from 'string' or length(btrim(p->>'summary')) not between 1 and 8000 or jsonb_typeof(p->'claims') is distinct from 'array' then raise exception 'invalid candidate' using errcode='23514'; end if;
 if jsonb_array_length(p->'claims') not between 1 and 8 then raise exception 'claim bound' using errcode='23514'; end if;
 for claim in select value from jsonb_array_elements(p->'claims') loop
  if jsonb_typeof(claim)<>'object' or (select count(*) from jsonb_object_keys(claim))<>6 or not(claim ?& array['proposition','locator','uncertainty','sourceUri','rightsId','proofHash']) or claim->>'sourceUri' is distinct from uri or claim->>'rightsId' is distinct from j.rights_id::text or claim->>'proofHash' is distinct from proof or jsonb_typeof(claim->'proposition') is distinct from 'string' or length(btrim(claim->>'proposition')) not between 1 and 4000 or jsonb_typeof(claim->'locator') is distinct from 'string' or length(btrim(claim->>'locator')) not between 1 and 1000 or jsonb_typeof(claim->'uncertainty') is distinct from 'string' or length(btrim(claim->>'uncertainty')) not between 1 and 1000 then raise exception 'invalid claim provenance' using errcode='23514'; end if;
 end loop;
 if (select count(distinct lower(regexp_replace(btrim(x->>'proposition'),'[[:space:]]+',' ','g'))) from jsonb_array_elements(p->'claims') x)<>jsonb_array_length(p->'claims') then raise exception 'duplicate claim' using errcode='23514'; end if;
 h:=encode(sha256(convert_to(knowledge.canonical_candidate_json(j.canonical_key,p->>'domain','en-AU','global','general',p->>'summary',p->'claims',a),'UTF8')),'hex');
 fp:=encode(sha256(convert_to(jsonb_build_array(lower(regexp_replace(btrim(p->>'summary'),'[[:space:]]+',' ','g')),(select jsonb_agg(lower(regexp_replace(btrim(x->>'proposition'),'[[:space:]]+',' ','g')) order by lower(regexp_replace(btrim(x->>'proposition'),'[[:space:]]+',' ','g'))) from jsonb_array_elements(p->'claims') x))::text,'UTF8')),'hex');
 if j.correction_id is not null then
  if not exists(select 1 from knowledge.correction_intents i where i.id=j.correction_id and i.queue_principal=session_user and i.expected_hash=h) or exists(select 1 from knowledge.acquisition_candidates where fingerprint=fp) then return knowledge.fail_acquisition(p_id,p_token,false);end if;
  insert into knowledge.acquisition_candidates(canonical_key,source_id,rights_id,payload,content_hash,fingerprint,correction_id) values(j.canonical_key,j.source_id,j.rights_id,p,h,fp,j.correction_id) returning * into c;
  update knowledge.acquisition_jobs set state='staged',candidate_id=c.id,lease_token=null,lease_until=null,worker_session=null where id=p_id returning * into j;return j;
 end if;
 -- Ordinary intake cannot silently become a correction or duplicate a correction candidate.
 if exists(select 1 from knowledge.acquisition_candidates where correction_id is not null and (canonical_key=j.canonical_key or fingerprint=fp)) then return knowledge.fail_acquisition(p_id,p_token,false);end if;
 select * into c from knowledge.acquisition_candidates where canonical_key=j.canonical_key or fingerprint=fp order by (canonical_key=j.canonical_key) desc limit 1;
 if found then
  if c.fingerprint<>fp or c.source_id<>j.source_id or c.rights_id<>j.rights_id or c.payload->'claims'<>p->'claims' or c.payload->>'attribution'<>a then return knowledge.fail_acquisition(p_id,p_token,false); end if;
  update knowledge.acquisition_jobs set state='duplicate',candidate_id=c.id,lease_token=null,lease_until=null,worker_session=null where id=p_id returning * into j;
 else
  insert into knowledge.acquisition_candidates(canonical_key,source_id,rights_id,payload,content_hash,fingerprint) values(j.canonical_key,j.source_id,j.rights_id,p,h,fp) returning * into c;
  update knowledge.acquisition_jobs set state='staged',candidate_id=c.id,lease_token=null,lease_until=null,worker_session=null where id=p_id returning * into j;
 end if;
 return j;
end $$;
create or replace function knowledge.promote_acquisition(p_candidate uuid,p_previous uuid default null) returns uuid language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare ac knowledge.acquisition_candidates; d uuid; co uuid; v uuid; prev uuid; rev int; cl jsonb; i int:=0; cid uuid; eid uuid; t bigint; expiry bigint; origin text; proof text; uri text; credit text; body text;
begin
 if current_user<>'ske_ingest' then raise exception 'ingest required' using errcode='23514'; end if;
 perform pg_advisory_xact_lock(74004::bigint);
 select * into ac from knowledge.acquisition_candidates where id=p_candidate;
 if not found or not exists(select 1 from knowledge.acquisition_jobs j where j.candidate_id=p_candidate and j.state='staged') or not knowledge.rights_eligible(ac.rights_id,clock_timestamp()) then raise exception 'candidate unavailable' using errcode='23514'; end if;
 select version_id,predecessor_id into v,prev from knowledge.revision_lineage where candidate_id=p_candidate;
 if found then if prev is distinct from p_previous then raise exception 'promotion conflict' using errcode='23514'; end if; return v; end if;
 if (ac.correction_id is null and p_previous is not null) or (ac.correction_id is not null and not exists(select 1 from knowledge.correction_intents ci where ci.id=ac.correction_id and ci.predecessor_id=p_previous and ci.canonical_key=ac.canonical_key and ci.expected_hash=ac.content_hash and ci.source_id=ac.source_id and ci.rights_id=ac.rights_id)) then raise exception 'explicit correction predecessor required' using errcode='23514';end if;
 if jsonb_typeof(ac.payload)<>'object' or (select count(*) from jsonb_object_keys(ac.payload))<>12 or not(ac.payload ?& array['canonicalKey','domain','locale','jurisdiction','context','summary','claims','attribution','state','verified','publishable','synthetic']) or ac.payload->>'domain' is distinct from split_part(ac.canonical_key,':',1) or ac.payload->>'locale' is distinct from 'en-AU' or ac.payload->>'jurisdiction' is distinct from 'global' or ac.payload->>'context' is distinct from 'general' or jsonb_typeof(ac.payload->'summary') is distinct from 'string' or length(btrim(ac.payload->>'summary')) not between 1 and 8000 or jsonb_typeof(ac.payload->'claims') is distinct from 'array' or ac.payload->>'canonicalKey' is distinct from ac.canonical_key or ac.payload->'verified' is distinct from 'false'::jsonb or ac.payload->'publishable' is distinct from 'false'::jsonb or ac.payload->'synthetic' is distinct from 'true'::jsonb or ac.payload->>'state' is distinct from 'proposed' or jsonb_array_length(ac.payload->'claims') not between 1 and 8 then raise exception 'candidate shape' using errcode='23514'; end if;
 select s.uri,r.attribution,a.origin_group,a.proof_hash,least(floor(extract(epoch from r.valid_until)*1000),floor(extract(epoch from a.review_until)*1000))::bigint into uri,credit,origin,proof,expiry from knowledge.sources s join knowledge.source_rights r on r.source_id=s.id join knowledge.source_assessments a on a.rights_id=r.id where r.id=ac.rights_id and s.id=ac.source_id;
 t:=knowledge.now_ms();expiry:=least(expiry,t+3600000);
 if uri is null or uri !~ '^https://example[.]invalid/[a-z0-9/-]{1,160}$' or expiry<=t or ac.payload->>'attribution' is distinct from credit then raise exception 'original rights' using errcode='23514'; end if;
 select id into d from knowledge.domains where domain_key=split_part(ac.canonical_key,':',1);
 if not found then insert into knowledge.domains values(gen_random_uuid(),split_part(ac.canonical_key,':',1)) returning id into d; end if;
 select id into co from knowledge.concepts where canonical_key=ac.canonical_key;
 if not found then insert into knowledge.concepts values(gen_random_uuid(),d,ac.canonical_key) returning id into co; end if;
 select id,revision into prev,rev from knowledge.concept_versions where concept_id=co order by revision desc limit 1;
 if prev is distinct from p_previous then raise exception 'revision conflict' using errcode='23514'; end if;
 v:=gen_random_uuid();
 insert into knowledge.concept_versions(id,concept_id,revision,locale,classification,summary,content_hash) values(v,co,coalesce(rev,0)+1,'en-AU','original',ac.payload->>'summary',ac.content_hash);
 insert into knowledge.revision_lineage(version_id,candidate_id,predecessor_id) values(v,p_candidate,p_previous);
 for cl in select value from jsonb_array_elements(ac.payload->'claims') loop
  if jsonb_typeof(cl)<>'object' or (select count(*) from jsonb_object_keys(cl))<>6 or not(cl ?& array['proposition','locator','uncertainty','sourceUri','rightsId','proofHash']) or jsonb_typeof(cl->'proposition') is distinct from 'string' or length(btrim(cl->>'proposition')) not between 1 and 4000 or jsonb_typeof(cl->'locator') is distinct from 'string' or length(btrim(cl->>'locator')) not between 1 and 1000 or jsonb_typeof(cl->'uncertainty') is distinct from 'string' or length(btrim(cl->>'uncertainty')) not between 1 and 1000 or cl->>'sourceUri' is distinct from uri or cl->>'rightsId' is distinct from ac.rights_id::text or cl->>'proofHash' is distinct from proof then raise exception 'original provenance mismatch' using errcode='23514'; end if;
  cid:=gen_random_uuid();eid:=gen_random_uuid();
  insert into knowledge.claims values(cid,v,cl->>'proposition','global','general',to_timestamp(expiry/1000.0),cl->>'uncertainty');
  body:=knowledge.evidence_body(eid,ac.content_hash,i,cl->>'proposition',uri,ac.rights_id,proof,credit,cl->>'locator',origin,'support',t,expiry);
  insert into knowledge.evidence(id,claim_id,source_id,rights_id,locator,stance,integrity_hash,observed_ms,valid_until_ms) values(eid,cid,ac.source_id,ac.rights_id,cl->>'locator','support',encode(sha256(convert_to(body,'UTF8')),'hex'),t,expiry);
  insert into knowledge.claim_bindings values(v,cid,i,eid);
  i:=i+1;
 end loop;
 if knowledge.content_digest(v) is distinct from ac.content_hash then raise exception 'persisted content mismatch' using errcode='23514'; end if;
 return v;
end $$;
create or replace function knowledge.guard_lineage() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 if current_user<>'ske_ingest' or new.author_session<>session_user or not exists(
 select 1 from knowledge.acquisition_candidates ac join knowledge.concept_versions v on v.id=new.version_id join knowledge.concepts co on co.id=v.concept_id
 where ac.id=new.candidate_id and ac.canonical_key=co.canonical_key and ac.content_hash=v.content_hash
 and exists(select 1 from knowledge.acquisition_jobs j where j.candidate_id=ac.id and j.state='staged')
 and ((ac.correction_id is null and new.predecessor_id is null) or exists(select 1 from knowledge.correction_intents ci where ci.id=ac.correction_id and ci.predecessor_id=new.predecessor_id and ci.expected_hash=ac.content_hash and ci.canonical_key=ac.canonical_key and ci.source_id=ac.source_id and ci.rights_id=ac.rights_id))
 and (new.predecessor_id is not distinct from (select p.id from knowledge.concept_versions p where p.concept_id=v.concept_id and p.revision=v.revision-1))
 ) then raise exception 'lineage mismatch' using errcode='23514'; end if;
 return new;
end $$;
revoke all on knowledge.correction_intents from public,anon,authenticated,service_role,ske_read,ske_graph,ske_doom_store,ske_review,ske_publish,ske_revoke,ske_rights,ske_graph_admin;
revoke all on function knowledge.guard_correction_intent(),knowledge.request_correction(uuid,uuid,uuid,text,name,text),knowledge.correction_job_hash(uuid,text,uuid,uuid),knowledge.submit_correction(uuid,text,numeric) from public,anon,authenticated,service_role,ske_read;
grant execute on function knowledge.guard_correction_intent(),knowledge.request_correction(uuid,uuid,uuid,text,name,text) to ske_ingest;
grant execute on function knowledge.correction_job_hash(uuid,text,uuid,uuid),knowledge.submit_correction(uuid,text,numeric) to ske_queue;
reset role;
commit;
