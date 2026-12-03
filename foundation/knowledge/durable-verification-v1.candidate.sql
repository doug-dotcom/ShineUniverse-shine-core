-- TGS-002 GO 04: disposable candidate, installed only after GO 03 acceptance.
begin;
set local role ske_owner;
set local search_path=pg_catalog,knowledge;
alter table knowledge.evidence add column observed_ms bigint, add column valid_until_ms bigint;
alter table knowledge.evidence add check((observed_ms is null and valid_until_ms is null) or (observed_ms>=0 and valid_until_ms>observed_ms and valid_until_ms-observed_ms<=86400000));
create table knowledge.revision_lineage(
 version_id uuid primary key references knowledge.concept_versions,
 candidate_id uuid not null unique references knowledge.acquisition_candidates,
 predecessor_id uuid references knowledge.concept_versions,
 author_session name not null default session_user check(author_session=session_user)
);
create table knowledge.claim_bindings(
 version_id uuid not null references knowledge.revision_lineage,
 claim_id uuid not null unique references knowledge.claims,
 ordinal int not null check(ordinal between 0 and 7),
 original_evidence_id uuid not null unique references knowledge.evidence,
 primary key(version_id,ordinal), foreign key(version_id,claim_id) references knowledge.claims(version_id,id)
);
create table knowledge.durable_review_attestations(
 version_id uuid primary key references knowledge.revision_lineage,
 content_hash text not null check(content_hash ~ '^[0-9a-f]{64}$'),
 evidence_hash text not null check(evidence_hash ~ '^[0-9a-f]{64}$'),
 reviewer_session name not null default session_user check(reviewer_session=session_user),
 disposition text not null check(disposition in ('approved','quarantined')),
 rationale text not null check(length(btrim(rationale)) between 1 and 2000),
 valid_until timestamptz not null,
 receipt_id uuid unique references knowledge.revision_receipts deferrable initially deferred,
 attestation_hash text not null check(attestation_hash ~ '^[0-9a-f]{64}$'),
 check((disposition='approved')=(receipt_id is not null))
);
do $$ declare t text; begin
 foreach t in array array['revision_lineage','claim_bindings','durable_review_attestations'] loop
 execute format('alter table knowledge.%I enable row level security',t);
 execute format('alter table knowledge.%I force row level security',t);
 execute format('create policy durable_read on knowledge.%I for select to ske_ingest,ske_review,ske_publish,ske_revoke using(true)',t);
 execute format('grant select on knowledge.%I to ske_ingest,ske_review,ske_publish,ske_revoke',t);
 end loop;
end $$;
create policy lineage_insert on knowledge.revision_lineage for insert to ske_ingest with check(author_session=session_user);
create policy binding_insert on knowledge.claim_bindings for insert to ske_ingest with check(true);
create policy attestation_insert on knowledge.durable_review_attestations for insert to ske_review with check(reviewer_session=session_user);
grant insert on knowledge.revision_lineage,knowledge.claim_bindings to ske_ingest;
grant insert on knowledge.durable_review_attestations to ske_review;
-- Trusted synthetic ingest reads only completed staging; no access to active leases.
create policy ingest_completed_jobs on knowledge.acquisition_jobs for select to ske_ingest using(state='staged');
create policy ingest_staged_candidates on knowledge.acquisition_candidates for select to ske_ingest using(true);
create policy review_staged_candidates on knowledge.acquisition_candidates for select to ske_review,ske_publish,ske_revoke using(true);
grant select on knowledge.acquisition_jobs,knowledge.acquisition_candidates to ske_ingest;
grant select on knowledge.acquisition_candidates to ske_review,ske_publish,ske_revoke;
create function knowledge.now_ms() returns bigint language sql volatile security invoker set search_path=pg_catalog,knowledge as $$ select floor(extract(epoch from clock_timestamp())*1000)::bigint $$;
-- Compact scalar JSON, stable order (same as JS evidence body). No JSONB key-order dependency.
create function knowledge.evidence_body(p_id uuid,p_content text,p_index int,p_prop text,p_uri text,p_rights uuid,p_proof text,p_credit text,p_locator text,p_origin text,p_stance text,p_observed bigint,p_until bigint)
returns text language sql immutable security invoker set search_path=pg_catalog,knowledge as $$
 select '{'||string_agg(to_json(k)::text||':'||v::text,',' order by n)||'}'
 from json_each(json_build_object('id',p_id::text,'contentHash',p_content,'claimIndex',p_index,'proposition',p_prop,'sourceUri',p_uri,'rightsId',p_rights::text,'proofHash',p_proof,'attribution',p_credit,'locator',p_locator,'originGroup',p_origin,'stance',p_stance,'observedAt',p_observed,'validUntil',p_until,'synthetic',true)) with ordinality as q(k,v,n)
$$;
create function knowledge.persisted_evidence_body(p_id uuid) returns text language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select knowledge.evidence_body(e.id,v.content_hash,b.ordinal,c.proposition,s.uri,r.id,a.proof_hash,r.attribution,e.locator,a.origin_group,e.stance,e.observed_ms,e.valid_until_ms)
 from knowledge.evidence e join knowledge.claims c on c.id=e.claim_id join knowledge.claim_bindings b on b.claim_id=c.id join knowledge.concept_versions v on v.id=c.version_id join knowledge.sources s on s.id=e.source_id join knowledge.source_rights r on r.id=e.rights_id join knowledge.source_assessments a on a.rights_id=r.id where e.id=p_id and e.observed_ms is not null and e.valid_until_ms is not null
$$;
create function knowledge.persisted_evidence_json(p_version uuid) returns text language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select case when count(*) between 1 and 64 and bool_and(body is not null and encode(sha256(convert_to(body,'UTF8')),'hex')=integrity_hash)
 then '['||string_agg(left(body,length(body)-1)||',"integrityHash":'||to_json(integrity_hash)::text||'}',',' order by id)||']' end
 from (select e.id,e.integrity_hash,knowledge.persisted_evidence_body(e.id) body from knowledge.evidence e join knowledge.claims c on c.id=e.claim_id where c.version_id=p_version) q
$$;
create function knowledge.persisted_evidence_hash(p_version uuid) returns text language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select encode(sha256(convert_to(knowledge.persisted_evidence_json(p_version),'UTF8')),'hex')
$$;
-- Keep legacy digest only for pre-GO04 fixtures; mapped revisions must use explicit ordering and source binding.
create function knowledge.legacy_content_digest(p_version uuid) returns text language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select encode(sha256(convert_to(knowledge.canonical_candidate_json(co.canonical_key,d.domain_key,v.locale,'global','general',v.summary,
 jsonb_agg(jsonb_build_object('proposition',c.proposition,'locator',e.locator,'uncertainty',c.uncertainty,'sourceUri',s.uri,'rightsId',r.id::text,'proofHash',a.proof_hash) order by c.id),min(r.attribution)),'UTF8')),'hex')
 from knowledge.concept_versions v join knowledge.concepts co on co.id=v.concept_id join knowledge.domains d on d.id=co.domain_id
 join knowledge.claims c on c.version_id=v.id
 join lateral (select * from knowledge.evidence e where e.claim_id=c.id and e.stance='support' order by e.id limit 1) e on true
 join knowledge.sources s on s.id=e.source_id join knowledge.source_rights r on r.id=e.rights_id join knowledge.source_assessments a on a.rights_id=r.id
 where v.id=p_version and v.locale='en-AU' and co.canonical_key ~ ('^'||d.domain_key||':[a-z0-9-]{1,80}:en-AU:global:general$')
 group by co.canonical_key,d.domain_key,v.locale,v.summary
 having count(distinct r.attribution)=1 and bool_and(c.jurisdiction='global' and c.context_key='general') and count(*)=(select count(*) from knowledge.claims where version_id=p_version)
$$;
create or replace function knowledge.content_digest(p_version uuid) returns text language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select case when exists(select 1 from knowledge.revision_lineage where version_id=p_version) then
 (select encode(sha256(convert_to(knowledge.canonical_candidate_json(co.canonical_key,d.domain_key,v.locale,'global','general',v.summary,
 jsonb_agg(jsonb_build_object('proposition',c.proposition,'locator',e.locator,'uncertainty',c.uncertainty,'sourceUri',s.uri,'rightsId',r.id::text,'proofHash',a.proof_hash) order by b.ordinal),min(r.attribution)),'UTF8')),'hex')
 from knowledge.concept_versions v join knowledge.concepts co on co.id=v.concept_id join knowledge.domains d on d.id=co.domain_id
 join knowledge.claim_bindings b on b.version_id=v.id join knowledge.claims c on c.id=b.claim_id
 join knowledge.evidence e on e.id=b.original_evidence_id and e.claim_id=c.id and e.stance='support'
 join knowledge.sources s on s.id=e.source_id join knowledge.source_rights r on r.id=e.rights_id join knowledge.source_assessments a on a.rights_id=r.id
 where v.id=p_version and v.locale='en-AU'
 group by co.canonical_key,d.domain_key,v.locale,v.summary
 having count(distinct r.attribution)=1 and bool_and(c.jurisdiction='global' and c.context_key='general') and count(*)=(select count(*) from knowledge.claims where version_id=p_version) and min(b.ordinal)=0 and max(b.ordinal)=count(*)-1)
 else knowledge.legacy_content_digest(p_version) end
$$;
create function knowledge.promote_acquisition(p_candidate uuid,p_previous uuid default null) returns uuid language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare ac knowledge.acquisition_candidates; d uuid; co uuid; v uuid; prev uuid; rev int; cl jsonb; i int:=0; cid uuid; eid uuid; t bigint; expiry bigint; origin text; proof text; uri text; credit text; body text;
begin
 if current_user<>'ske_ingest' then raise exception 'ingest required' using errcode='23514'; end if;
 perform pg_advisory_xact_lock(74004::bigint);
 select * into ac from knowledge.acquisition_candidates where id=p_candidate;
 if not found or not exists(select 1 from knowledge.acquisition_jobs j where j.candidate_id=p_candidate and j.state='staged') or not knowledge.rights_eligible(ac.rights_id,clock_timestamp()) then raise exception 'candidate unavailable' using errcode='23514'; end if;
 select version_id,predecessor_id into v,prev from knowledge.revision_lineage where candidate_id=p_candidate;
 if found then if prev is distinct from p_previous then raise exception 'promotion conflict' using errcode='23514'; end if; return v; end if;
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
create function knowledge.append_corroboration(p_version uuid,p_ordinal int,p_rights uuid,p_locator text,p_stance text default 'support') returns uuid language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare b knowledge.claim_bindings; cid uuid; prop text; h text; s uuid; uri text; proof text; credit text; origin text; t bigint; expiry bigint; eid uuid; body text;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_version::text,0));perform pg_advisory_xact_lock(74004::bigint);
 if not knowledge.current_revision(p_version) or exists(select 1 from knowledge.durable_review_attestations where version_id=p_version) or not knowledge.rights_eligible(p_rights,clock_timestamp()) or p_stance is null or p_stance not in ('support','contradict') or p_locator is null or length(btrim(p_locator)) not between 1 and 1000 then raise exception 'corroboration unavailable' using errcode='23514'; end if;
 select * into b from knowledge.claim_bindings where version_id=p_version and ordinal=p_ordinal;
 if not found then raise exception 'unknown claim' using errcode='23514'; end if;
 select c.proposition,v.content_hash into prop,h from knowledge.claims c join knowledge.concept_versions v on v.id=c.version_id where c.id=b.claim_id;
 select r.source_id,s.uri,a.proof_hash,r.attribution,a.origin_group,least(floor(extract(epoch from r.valid_until)*1000),floor(extract(epoch from a.review_until)*1000))::bigint into s,uri,proof,credit,origin,expiry from knowledge.source_rights r join knowledge.sources s on s.id=r.source_id join knowledge.source_assessments a on a.rights_id=r.id where r.id=p_rights;
 t:=knowledge.now_ms();expiry:=least(expiry,t+3600000);eid:=gen_random_uuid();
 if uri !~ '^https://example[.]invalid/' or expiry<=t or (select count(*) from knowledge.evidence e join knowledge.claims c on c.id=e.claim_id where c.version_id=p_version)>=64 then raise exception 'evidence bound' using errcode='23514'; end if;
 body:=knowledge.evidence_body(eid,h,p_ordinal,prop,uri,p_rights,proof,credit,p_locator,origin,p_stance,t,expiry);
 insert into knowledge.evidence(id,claim_id,source_id,rights_id,locator,stance,integrity_hash,observed_ms,valid_until_ms) values(eid,b.claim_id,s,p_rights,p_locator,p_stance,encode(sha256(convert_to(body,'UTF8')),'hex'),t,expiry);
 return eid;
end $$;
create function knowledge.durable_review_input(p_version uuid) returns jsonb language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select jsonb_build_object('versionId',v.id,'revision',v.revision,'contentHash',v.content_hash,'author',l.author_session,'reviewer',session_user,'candidate',ac.payload,'evidenceJson',knowledge.persisted_evidence_json(v.id),'nowMs',knowledge.now_ms(),
 'rights',(select jsonb_object_agg(r.id::text,jsonb_build_object('synthetic',true,'assetUri',s.uri,'proofHash',a.proof_hash,'disposition',a.disposition,'withdrawn',exists(select 1 from knowledge.source_rights_withdrawals w where w.rights_id=r.id),'territory',r.territory,'reliability',a.reliability,'licenceClass',a.licence_class,'commercial',r.commercial_allowed,'acquisition',a.acquisition_allowed,'adaptation',a.adaptation_allowed,'redistribution',a.redistribution_allowed,'thirdPartyCleared',a.third_party_cleared,'attributionChecked',a.attribution_checked,'attribution',r.attribution,'validUntil',floor(extract(epoch from r.valid_until)*1000)::bigint,'reviewUntil',floor(extract(epoch from a.review_until)*1000)::bigint)) from knowledge.source_rights r join knowledge.sources s on s.id=r.source_id join knowledge.source_assessments a on a.rights_id=r.id where r.id in(select e.rights_id from knowledge.evidence e join knowledge.claims c on c.id=e.claim_id where c.version_id=v.id)))
 from knowledge.concept_versions v join knowledge.revision_lineage l on l.version_id=v.id join knowledge.acquisition_candidates ac on ac.id=l.candidate_id where v.id=p_version
$$;
create function knowledge.durable_review_digest(v uuid,h text,e text,actor name,disposition text,rationale text,expiry timestamptz,rid uuid) returns text language sql immutable security invoker set search_path=pg_catalog,knowledge as $$
 select encode(sha256(convert_to(jsonb_build_array('ske-durable-review-v1',v::text,h,e,actor::text,disposition,rationale,extract(epoch from expiry)::text,rid::text)::text,'UTF8')),'hex')
$$;
create function knowledge.persist_review(p_version uuid,p_content text,p_evidence text,p_decision text,p_reason text,p_summary boolean,p_atomic boolean) returns knowledge.durable_review_attestations language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare x knowledge.durable_review_attestations; l knowledge.revision_lineage; r uuid; expiry timestamptz; d text; t bigint;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_version::text,0));perform pg_advisory_xact_lock(74004::bigint);
 select * into l from knowledge.revision_lineage where version_id=p_version;
 if not found or current_user<>'ske_review' or l.author_session=session_user or p_decision is null or p_decision not in ('approve','reject') or p_reason is null or length(btrim(p_reason)) not between 1 and 2000 or p_summary is null or p_atomic is null then raise exception 'reviewer or request denied' using errcode='23514'; end if;
 if p_content is distinct from knowledge.content_digest(p_version) or p_evidence is distinct from knowledge.persisted_evidence_hash(p_version) or p_evidence is null or p_content is null then raise exception 'review integrity mismatch' using errcode='23514'; end if;
 if not knowledge.current_revision(p_version) or exists(select 1 from knowledge.revocation_events where version_id=p_version) then raise exception 'revision unavailable' using errcode='23514'; end if;
 d:=case when p_decision='approve' and p_summary and p_atomic then 'approved' else 'quarantined' end;
 select * into x from knowledge.durable_review_attestations where version_id=p_version;
 if found then if x.content_hash<>p_content or x.evidence_hash<>p_evidence or x.reviewer_session<>session_user or x.disposition<>d or x.rationale<>p_reason then raise exception 'immutable review conflict' using errcode='23514'; end if; return x; end if;
 t:=knowledge.now_ms();
 if d='approved' then
 if exists(select 1 from knowledge.claims c where c.version_id=p_version and not knowledge.claim_corroborated(c.id,clock_timestamp())) or exists(select 1 from knowledge.evidence e join knowledge.claims c on c.id=e.claim_id where c.version_id=p_version and (e.stance<>'support' or e.observed_ms is null or e.observed_ms>t or t-e.observed_ms>=86400000 or e.valid_until_ms<=t or not knowledge.rights_eligible(e.rights_id,clock_timestamp()))) then raise exception 'review evidence unavailable' using errcode='23514'; end if;
 select least(min(c.valid_until),to_timestamp(min(e.valid_until_ms)/1000.0),min(sr.valid_until),min(a.review_until)) into expiry from knowledge.claims c join knowledge.evidence e on e.claim_id=c.id join knowledge.source_rights sr on sr.id=e.rights_id join knowledge.source_assessments a on a.rights_id=sr.id where c.version_id=p_version;
 if expiry<=clock_timestamp() then raise exception 'expired review' using errcode='23514'; end if;
 r:=gen_random_uuid();
 else expiry:=clock_timestamp();r:=null;end if;
 insert into knowledge.durable_review_attestations values(p_version,p_content,p_evidence,session_user,d,p_reason,expiry,r,knowledge.durable_review_digest(p_version,p_content,p_evidence,session_user,d,p_reason,expiry,r)) returning * into x;
 insert into knowledge.verification_decisions(id,claim_id,disposition,reason,policy_revision) select gen_random_uuid(),id,case when d='approved' then 'approved' else 'rejected' end,p_reason,'ske-verification-v1' from knowledge.claims where version_id=p_version;
 if r is not null then
 insert into knowledge.revision_receipts(id,version_id,content_hash,manifest_hash,receipt_hash,policy,valid_until)
 values(r,p_version,p_content,knowledge.review_manifest_digest(p_version),knowledge.receipt_digest(r,p_version,p_content,knowledge.review_manifest_digest(p_version),current_user,session_user,'ske-verification-v1',expiry),'ske-verification-v1',expiry);
 end if;return x;
end $$;
-- Review roles remain trusted internal executors, not externally exposed workers.
-- Seal mapped evidence/bindings on any attestation, including quarantined reviews.
create function knowledge.guard_lineage() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 if current_user<>'ske_ingest' or new.author_session<>session_user or not exists(
 select 1 from knowledge.acquisition_candidates ac join knowledge.concept_versions v on v.id=new.version_id join knowledge.concepts co on co.id=v.concept_id
 where ac.id=new.candidate_id and ac.canonical_key=co.canonical_key and ac.content_hash=v.content_hash
 and exists(select 1 from knowledge.acquisition_jobs j where j.candidate_id=ac.id and j.state='staged')
 and (new.predecessor_id is not distinct from (select p.id from knowledge.concept_versions p where p.concept_id=v.concept_id and p.revision=v.revision-1))
 ) then raise exception 'lineage mismatch' using errcode='23514'; end if;
 return new;
end $$;
create trigger durable_lineage_guard before insert on knowledge.revision_lineage for each row execute function knowledge.guard_lineage();
create function knowledge.guard_durable_binding() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(new.version_id::text,0));perform pg_advisory_xact_lock(74004::bigint);
 if exists(select 1 from knowledge.durable_review_attestations where version_id=new.version_id)
 or exists(select 1 from knowledge.verification_decisions d join knowledge.claims c on c.id=d.claim_id where c.version_id=new.version_id)
 or not exists(select 1 from knowledge.evidence e where e.id=new.original_evidence_id and e.claim_id=new.claim_id and e.stance='support')
 then raise exception 'binding sealed or invalid' using errcode='23514'; end if;
 return new;
end $$;
create trigger durable_binding_guard before insert on knowledge.claim_bindings for each row execute function knowledge.guard_durable_binding();
create function knowledge.guard_durable_attestation() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(new.version_id::text,0));perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_review' or new.reviewer_session<>session_user or not exists(select 1 from knowledge.revision_lineage l where l.version_id=new.version_id and l.author_session<>session_user)
 or not knowledge.current_revision(new.version_id) or exists(select 1 from knowledge.revocation_events where version_id=new.version_id)
 or new.content_hash is distinct from knowledge.content_digest(new.version_id)
 or new.evidence_hash is distinct from knowledge.persisted_evidence_hash(new.version_id)
 or new.attestation_hash is distinct from knowledge.durable_review_digest(new.version_id,new.content_hash,new.evidence_hash,new.reviewer_session,new.disposition,new.rationale,new.valid_until,new.receipt_id)
 then raise exception 'invalid durable attestation' using errcode='23514'; end if;
 if new.disposition='approved' and (new.valid_until<=clock_timestamp() or exists(select 1 from knowledge.claims c where c.version_id=new.version_id and (c.valid_until<new.valid_until or not knowledge.claim_corroborated(c.id,new.valid_until))) or exists(select 1 from knowledge.evidence e join knowledge.claims c on c.id=e.claim_id where c.version_id=new.version_id and (e.stance<>'support' or e.observed_ms>knowledge.now_ms() or e.valid_until_ms<floor(extract(epoch from new.valid_until)*1000) or not knowledge.rights_eligible(e.rights_id,new.valid_until)))) then raise exception 'attestation evidence denied' using errcode='23514'; end if;
 return new;
end $$;
create trigger durable_attestation_guard before insert on knowledge.durable_review_attestations for each row execute function knowledge.guard_durable_attestation();
-- Existing legacy fixtures are intentionally separate; mapped revisions need the durable receipt.
create function knowledge.guard_durable_receipt() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 if exists(select 1 from knowledge.revision_lineage l join knowledge.concept_versions prior on prior.id=l.version_id join knowledge.concept_versions target on target.concept_id=prior.concept_id where target.id=new.version_id) and not exists(select 1 from knowledge.durable_review_attestations x where x.version_id=new.version_id and x.disposition='approved' and x.receipt_id=new.id and x.content_hash=new.content_hash and x.evidence_hash=knowledge.persisted_evidence_hash(new.version_id) and x.reviewer_session=session_user and x.valid_until=new.valid_until and x.attestation_hash=knowledge.durable_review_digest(x.version_id,x.content_hash,x.evidence_hash,x.reviewer_session,x.disposition,x.rationale,x.valid_until,x.receipt_id)) then raise exception 'durable review receipt required' using errcode='23514'; end if;
 return new;
end $$;
create trigger durable_receipt_gate before insert on knowledge.revision_receipts for each row execute function knowledge.guard_durable_receipt();
create function knowledge.guard_durable_publication() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 if exists(select 1 from knowledge.revision_lineage l join knowledge.concept_versions prior on prior.id=l.version_id join knowledge.concept_versions target on target.concept_id=prior.concept_id where target.id=new.version_id) and not exists(select 1 from knowledge.durable_review_attestations x where x.version_id=new.version_id and x.disposition='approved' and x.receipt_id=new.receipt_id and x.evidence_hash=knowledge.persisted_evidence_hash(new.version_id) and x.valid_until>=new.valid_until and x.attestation_hash=knowledge.durable_review_digest(x.version_id,x.content_hash,x.evidence_hash,x.reviewer_session,x.disposition,x.rationale,x.valid_until,x.receipt_id)) then raise exception 'durable publication denied' using errcode='23514'; end if; return new;
end $$;
create trigger durable_publication_gate before insert on knowledge.publication_snapshots for each row execute function knowledge.guard_durable_publication();
create function knowledge.durable_status(p_version uuid) returns text language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select case when not exists(select 1 from knowledge.revision_lineage where version_id=p_version) then 'unavailable' when not knowledge.current_revision(p_version) then 'superseded'
 when exists(select 1 from knowledge.revocation_events where version_id=p_version) then 'quarantined'
 when not exists(select 1 from knowledge.durable_review_attestations where version_id=p_version) then 'proposed'
 when exists(select 1 from knowledge.durable_review_attestations x join knowledge.revision_receipts r on r.id=x.receipt_id where x.version_id=p_version and x.disposition='approved' and x.valid_until>clock_timestamp() and x.content_hash=knowledge.content_digest(p_version) and x.evidence_hash=knowledge.persisted_evidence_hash(p_version) and x.attestation_hash=knowledge.durable_review_digest(x.version_id,x.content_hash,x.evidence_hash,x.reviewer_session,x.disposition,x.rationale,x.valid_until,x.receipt_id) and r.manifest_hash=knowledge.review_manifest_digest(p_version) and not exists(select 1 from knowledge.evidence e join knowledge.claims c on c.id=e.claim_id where c.version_id=p_version and (e.valid_until_ms<=knowledge.now_ms() or not knowledge.rights_eligible(e.rights_id,clock_timestamp())))) then 'synthetic-approved' else 'quarantined' end
$$;
revoke all on knowledge.revision_lineage,knowledge.claim_bindings,knowledge.durable_review_attestations from public,anon,authenticated,service_role,ske_read,ske_queue,ske_rights;
-- New functions default deny; explicit grants below. No runtime membership.
revoke all on all functions in schema knowledge from public,anon,authenticated,service_role,ske_read;
grant execute on function knowledge.now_ms(),knowledge.evidence_body(uuid,text,int,text,text,uuid,text,text,text,text,text,bigint,bigint),knowledge.persisted_evidence_body(uuid),knowledge.persisted_evidence_json(uuid),knowledge.persisted_evidence_hash(uuid),knowledge.legacy_content_digest(uuid),knowledge.durable_review_digest(uuid,text,text,name,text,text,timestamptz,uuid),knowledge.durable_status(uuid) to ske_ingest,ske_review,ske_publish,ske_revoke;
grant execute on function knowledge.promote_acquisition(uuid,uuid),knowledge.append_corroboration(uuid,int,uuid,text,text) to ske_ingest;
grant execute on function knowledge.durable_review_input(uuid),knowledge.persist_review(uuid,text,text,text,text,boolean,boolean),knowledge.guard_durable_receipt() to ske_review;
grant execute on function knowledge.guard_durable_publication() to ske_publish;
grant execute on function knowledge.guard_durable_binding(),knowledge.guard_lineage() to ske_ingest;
grant execute on function knowledge.guard_durable_attestation() to ske_review;
reset role;
commit;
