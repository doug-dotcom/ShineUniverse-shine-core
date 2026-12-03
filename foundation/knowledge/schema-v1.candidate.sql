-- SKE GO 03 candidate. Do not apply to hosted databases. No runtime login provisioning.
begin;
create role ske_owner nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
create role ske_ingest nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
create role ske_review nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
create role ske_publish nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
create role ske_revoke nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
create role ske_read nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
create role ske_rights nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
create schema knowledge authorization ske_owner;
revoke all on schema knowledge from public, anon, authenticated, service_role;
grant usage on schema knowledge to ske_ingest,ske_review,ske_publish,ske_revoke,ske_read,ske_rights;
-- Migration administrator is trusted; actual production owner/membership must be audited.
set local role ske_owner;
set local search_path=pg_catalog,knowledge;
alter default privileges in schema knowledge revoke execute on functions from public;
alter default privileges in schema knowledge revoke all on tables from public;
create table knowledge.domains(id uuid primary key, domain_key text not null unique check(domain_key ~ '^[a-z0-9-]{1,80}$'));
create table knowledge.concepts(id uuid primary key, domain_id uuid not null references knowledge.domains, canonical_key text not null unique check(length(canonical_key) between 1 and 200));
create table knowledge.concept_versions(id uuid primary key, concept_id uuid not null references knowledge.concepts, revision integer not null check(revision>0), locale text not null check(length(locale) between 2 and 20), classification text not null check(classification in ('public','licensed','original','restricted','quarantined')), summary text not null check(length(summary) between 1 and 8000), content_hash text not null check(content_hash ~ '^[0-9a-f]{64}$'), author_role name not null default current_user check(author_role='ske_ingest'), created_at timestamptz not null default now(), unique(concept_id,revision));
create table knowledge.claims(id uuid primary key, version_id uuid not null references knowledge.concept_versions, proposition text not null check(length(proposition) between 1 and 4000), jurisdiction text not null, context_key text not null, valid_until timestamptz not null, uncertainty text not null check(length(uncertainty) between 1 and 1000), unique(version_id,id));
create table knowledge.sources(id uuid primary key, uri text not null unique check(uri ~ '^https://[^/@[:space:]]+(/[^[:space:]]*)?$' and length(uri)<=2048), publisher text not null check(length(publisher) between 1 and 300), retrieved_at timestamptz not null);
create table knowledge.source_rights(id uuid primary key, source_id uuid not null references knowledge.sources, licence text not null check(length(licence) between 1 and 300), rights_evidence text not null check(length(rights_evidence) between 1 and 2000), commercial_allowed boolean not null default false, attribution text not null check(length(attribution) between 1 and 2000), territory text not null, valid_until timestamptz not null, unique(source_id,id));
-- GO 04: independently assessed, asset-specific rights.
create table knowledge.source_assessments(
 rights_id uuid primary key references knowledge.source_rights,
 reliability text not null check(reliability in ('primary','peer_reviewed','institutional','secondary','unverified')),
 licence_class text not null check(licence_class in ('cc0','cc-by','public-domain','written-permission','original','unknown','restricted','cc-by-nc','cc-by-nd','cc-by-sa')),
 origin_group text check(origin_group ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
 asset_scope text not null check(length(btrim(asset_scope)) between 1 and 1000),
 terms_uri text not null check(terms_uri ~ '^https://[^/@[:space:]]+(/[^[:space:]]*)?$' and length(terms_uri)<=2048),
 proof_hash text not null check(proof_hash ~ '^[0-9a-f]{64}$'),
 acquisition_allowed boolean not null default false,
 adaptation_allowed boolean not null default false,
 redistribution_allowed boolean not null default false,
 third_party_cleared boolean not null default false,
 attribution_checked boolean not null default false,
 disposition text not null check(disposition in ('approved','quarantined','rejected')),
 assessor_role name not null default current_user check(assessor_role='ske_rights'),
 assessed_at timestamptz not null default now(),
 review_until timestamptz not null,
 check(review_until>assessed_at),
 check(disposition<>'approved' or (reliability in ('primary','peer_reviewed','institutional') and licence_class in ('cc0','cc-by','public-domain','written-permission','original') and origin_group is not null and acquisition_allowed and adaptation_allowed and redistribution_allowed and third_party_cleared and attribution_checked))
);
create table knowledge.source_rights_withdrawals(
 rights_id uuid primary key references knowledge.source_rights,
 reason text not null check(length(btrim(reason)) between 1 and 1000),
 withdrawn_at timestamptz not null default now()
);
create table knowledge.evidence(id uuid primary key, claim_id uuid not null references knowledge.claims, source_id uuid not null references knowledge.sources, rights_id uuid not null, locator text not null check(length(locator) between 1 and 1000), stance text not null check(stance in ('support','contradict')), integrity_hash text not null check(integrity_hash ~ '^[0-9a-f]{64}$'), foreign key(source_id,rights_id) references knowledge.source_rights(source_id,id), unique(claim_id,source_id,locator,stance));
create table knowledge.verification_decisions(id uuid primary key, claim_id uuid not null unique references knowledge.claims, reviewer_role name not null default current_user check(reviewer_role='ske_review'), disposition text not null check(disposition in ('approved','rejected')), reason text not null check(length(reason) between 1 and 2000), policy_revision text not null, reviewed_at timestamptz not null default now());
create table knowledge.relationships(id uuid primary key, from_concept uuid not null references knowledge.concepts, to_concept uuid not null references knowledge.concepts, evidence_id uuid not null references knowledge.evidence, edge_type text not null check(edge_type in ('related','broader','narrower','analogy')), check(from_concept<>to_concept), unique(from_concept,to_concept,edge_type));
create table knowledge.jobs(id uuid primary key, principal text not null, idempotency_key text not null, payload_hash text not null check(payload_hash ~ '^[0-9a-f]{64}$'), state text not null default 'queued' check(state in ('queued','quarantined')), attempts integer not null default 0 check(attempts=0), paid_cost numeric not null default 0 check(paid_cost=0), unique(principal,idempotency_key));
-- TGS-002 GO 02: immutable role-issued review receipt, not a live identity/signature.
create table knowledge.revision_receipts(
 id uuid primary key, version_id uuid not null unique references knowledge.concept_versions,
 content_hash text not null check(content_hash ~ '^[0-9a-f]{64}$'),
 manifest_hash text not null check(manifest_hash ~ '^[0-9a-f]{64}$'),
 receipt_hash text not null check(receipt_hash ~ '^[0-9a-f]{64}$'),
 reviewer_role name not null default current_user check(reviewer_role='ske_review'),
 issuer_session name not null default session_user,
 policy text not null check(policy='ske-verification-v1'),
 valid_until timestamptz not null,
 unique(id,version_id,content_hash)
);
create table knowledge.publication_snapshots(id uuid primary key, version_id uuid not null references knowledge.concept_versions, app_id text not null check(app_id='doom'), audience text not null check(audience='public'), territory text not null check(territory='global'), content_hash text not null check(content_hash ~ '^[0-9a-f]{64}$'), valid_until timestamptz not null, receipt_id uuid not null, publisher_role name not null default current_user check(publisher_role='ske_publish'), created_at timestamptz not null default now(), foreign key(receipt_id,version_id,content_hash) references knowledge.revision_receipts(id,version_id,content_hash), unique(version_id,app_id,audience,content_hash), check(valid_until>created_at and valid_until<=created_at+interval '1 day'));
create table knowledge.revocation_events(sequence bigint generated always as identity primary key, version_id uuid not null references knowledge.concept_versions, reason text not null check(reason in ('withdrawn','stale','disputed','rights','superseded')), created_at timestamptz not null default now());
create table knowledge.consumer_acknowledgements(app_id text not null check(app_id='doom'), sequence bigint not null references knowledge.revocation_events(sequence), acknowledged_at timestamptz not null default now(), primary key(app_id,sequence));
-- GO 08: bounded retrieval index candidates. No reader grants or runtime search route.
create index ske_concepts_domain_key_idx on knowledge.concepts(domain_id,canonical_key);
create index ske_claims_version_idx on knowledge.claims(version_id);
create index ske_evidence_claim_idx on knowledge.evidence(claim_id,source_id,rights_id);
create index ske_evidence_rights_idx on knowledge.evidence(rights_id);
create index ske_relationships_from_idx on knowledge.relationships(from_concept,edge_type,to_concept);
create index ske_relationships_to_idx on knowledge.relationships(to_concept);
create index ske_revocations_version_idx on knowledge.revocation_events(version_id,sequence);
create index ske_snapshots_app_version_idx on knowledge.publication_snapshots(app_id,version_id);
-- Serialise per-version append/review/publish/revoke; immutable grants, no updates/deletes.
-- Once a review exists the entire version's claim/evidence set is sealed.
create function knowledge.rights_eligible(p_id uuid,p_until timestamptz) returns boolean language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select exists(select 1 from knowledge.source_rights r join knowledge.source_assessments a on a.rights_id=r.id where r.id=p_id and r.commercial_allowed and r.territory='global' and length(btrim(r.attribution))>0 and r.valid_until>=p_until and r.valid_until>statement_timestamp() and a.disposition='approved' and a.review_until>=p_until and a.review_until>statement_timestamp() and not exists(select 1 from knowledge.source_rights_withdrawals w where w.rights_id=r.id))
$$;
-- Independent origin grouping is a rights-assessor attestation, not an ingest assertion.
create function knowledge.claim_corroborated(p_claim uuid,p_until timestamptz) returns boolean language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select count(distinct e.source_id)>=2 and count(distinct a.origin_group)>=2
 from knowledge.evidence e join knowledge.source_assessments a on a.rights_id=e.rights_id
 where e.claim_id=p_claim and e.stance='support' and knowledge.rights_eligible(e.rights_id,p_until)
$$;
-- Fixed property ordering and compact UTF-8 JSON match verification-v1 candidateShape.
-- Claims are ordered by UUID; lowest eligible evidence UUID is the original source mapping.
create function knowledge.canonical_candidate_json(k text,d text,l text,j text,c text,s text,claims jsonb,a text)
returns text language sql immutable security invoker set search_path=pg_catalog,knowledge as $$
 select '{"canonicalKey":'||to_json(k)::text||',"domain":'||to_json(d)::text||',"locale":'||to_json(l)::text||',"jurisdiction":'||to_json(j)::text||',"context":'||to_json(c)::text||',"summary":'||to_json(s)::text||',"claims":['||
 coalesce((select string_agg('{"proposition":'||to_json(x->>'proposition')::text||',"locator":'||to_json(x->>'locator')::text||',"uncertainty":'||to_json(x->>'uncertainty')::text||',"sourceUri":'||to_json(x->>'sourceUri')::text||',"rightsId":'||to_json(x->>'rightsId')::text||',"proofHash":'||to_json(x->>'proofHash')::text||'}',',' order by n) from jsonb_array_elements(claims) with ordinality as q(x,n)),'')||
 '],"attribution":'||to_json(a)::text||',"synthetic":true}'
$$;
create function knowledge.content_digest(p_version uuid) returns text language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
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
-- Database-local manifest includes entire immutable evidence, source, rights and assessment rows and decisions.
-- jsonb text is a PostgreSQL-local encoding; not represented as portable JS canonical evidence.
create function knowledge.review_manifest_digest(p_version uuid) returns text language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select encode(sha256(convert_to(jsonb_build_object('version',to_jsonb(v),'concept',to_jsonb(co),'domain',to_jsonb(d),
 'claims',(select jsonb_agg(to_jsonb(c) order by c.id) from knowledge.claims c where c.version_id=v.id),
 'evidence',(select jsonb_agg(jsonb_build_object('evidence',to_jsonb(e),'source',to_jsonb(s),'rights',to_jsonb(r),'assessment',to_jsonb(a)) order by e.id) from knowledge.evidence e join knowledge.claims c on c.id=e.claim_id join knowledge.sources s on s.id=e.source_id join knowledge.source_rights r on r.id=e.rights_id join knowledge.source_assessments a on a.rights_id=r.id where c.version_id=v.id),
 'decisions',(select jsonb_agg(to_jsonb(q) order by q.id) from knowledge.verification_decisions q join knowledge.claims c on c.id=q.claim_id where c.version_id=v.id))::text,'UTF8')),'hex')
 from knowledge.concept_versions v join knowledge.concepts co on co.id=v.concept_id join knowledge.domains d on d.id=co.domain_id where v.id=p_version
$$ set timezone='UTC';
create function knowledge.receipt_digest(p_id uuid,p_version uuid,p_content text,p_manifest text,p_role name,p_session name,p_policy text,p_until timestamptz) returns text language sql immutable security invoker set search_path=pg_catalog,knowledge as $$
 select encode(sha256(convert_to(jsonb_build_array('ske-sql-review-v1',p_id::text,p_version::text,p_content,p_manifest,p_role::text,p_session::text,p_policy,extract(epoch from p_until)::text)::text,'UTF8')),'hex')
$$;
create function knowledge.current_revision(p_version uuid) returns boolean language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select exists(select 1 from knowledge.concept_versions v where v.id=p_version and not exists(select 1 from knowledge.concept_versions newer where newer.concept_id=v.concept_id and newer.revision>v.revision))
$$;
create function knowledge.guard_version_insert() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'read committed required' using errcode='23514'; end if;
 perform pg_advisory_xact_lock(74004::bigint);
 if new.revision<>coalesce((select max(revision)+1 from knowledge.concept_versions where concept_id=new.concept_id),1) then raise exception 'revision sequence' using errcode='23514'; end if;
 return new;
end $$;
create trigger version_sequence before insert on knowledge.concept_versions for each row execute function knowledge.guard_version_insert();
create function knowledge.guard_receipt() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'read committed required' using errcode='23514'; end if;
 perform pg_advisory_xact_lock(hashtextextended(new.version_id::text,0));
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_review' or new.reviewer_role<>current_user or new.issuer_session<>session_user or new.policy<>'ske-verification-v1' or new.valid_until<=statement_timestamp() or new.valid_until>statement_timestamp()+interval '1 day'
 or not knowledge.current_revision(new.version_id)
 or exists(select 1 from knowledge.revocation_events where version_id=new.version_id)
 or not exists(select 1 from knowledge.concept_versions v where v.id=new.version_id and v.content_hash=new.content_hash and v.classification in ('public','licensed','original'))
 or new.content_hash is distinct from knowledge.content_digest(new.version_id)
 or new.manifest_hash is distinct from knowledge.review_manifest_digest(new.version_id)
 or not exists(select 1 from knowledge.claims where version_id=new.version_id)
 or (select count(*) from knowledge.claims where version_id=new.version_id)>8
 or (select count(*) from knowledge.evidence e join knowledge.claims c on c.id=e.claim_id where c.version_id=new.version_id)>64
 or exists(select 1 from knowledge.evidence e join knowledge.claims c on c.id=e.claim_id where c.version_id=new.version_id and not exists(select 1 from knowledge.source_assessments a where a.rights_id=e.rights_id))
 or exists(select 1 from knowledge.claims c where c.version_id=new.version_id and (c.valid_until<new.valid_until or not knowledge.claim_corroborated(c.id,new.valid_until) or not exists(select 1 from knowledge.verification_decisions q where q.claim_id=c.id and q.disposition='approved' and q.policy_revision=new.policy) or exists(select 1 from knowledge.evidence e where e.claim_id=c.id and (e.stance<>'support' or not knowledge.rights_eligible(e.rights_id,new.valid_until)))))
 or new.receipt_hash is distinct from knowledge.receipt_digest(new.id,new.version_id,new.content_hash,new.manifest_hash,new.reviewer_role,new.issuer_session,new.policy,new.valid_until)
 then raise exception 'invalid review receipt' using errcode='23514'; end if;
 return new;
end $$;
create trigger receipt_gate before insert on knowledge.revision_receipts for each row execute function knowledge.guard_receipt();
create function knowledge.guard_write() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare v uuid;
begin
 if current_setting('transaction_isolation') <> 'read committed' then raise exception 'read committed required' using errcode='23514'; end if;
 if TG_TABLE_NAME='claims' then v:=new.version_id;
 elsif TG_TABLE_NAME in ('evidence','verification_decisions') then select version_id into v from knowledge.claims where id=new.claim_id;
 else v:=new.version_id; end if;
 if v is null then raise exception 'missing version' using errcode='23514'; end if;
 perform pg_advisory_xact_lock(hashtextextended(v::text,0));
 perform pg_advisory_xact_lock(74004::bigint);
 if TG_TABLE_NAME in ('claims','evidence') and exists(select 1 from knowledge.verification_decisions d join knowledge.claims c on c.id=d.claim_id where c.version_id=v) then raise exception 'sealed version' using errcode='23514'; end if;
 if TG_TABLE_NAME='verification_decisions' then
   new.reviewed_at:=now();
   if new.disposition='approved' then
   if new.policy_revision<>'ske-verification-v1' or not knowledge.claim_corroborated(new.claim_id,statement_timestamp()) then raise exception 'independent corroboration required' using errcode='23514'; end if;
   if not exists(select 1 from knowledge.evidence e join knowledge.source_rights r on r.id=e.rights_id where e.claim_id=new.claim_id and e.stance='support' and knowledge.rights_eligible(r.id,statement_timestamp())) or exists(select 1 from knowledge.evidence e where e.claim_id=new.claim_id and (e.stance='contradict' or not knowledge.rights_eligible(e.rights_id,statement_timestamp()))) then raise exception 'missing eligible support or unresolved contradiction' using errcode='23514'; end if;
   if not exists(select 1 from knowledge.claims c join knowledge.concept_versions cv on cv.id=c.version_id where c.id=new.claim_id and c.valid_until>now() and cv.author_role<>current_user and cv.classification in ('public','licensed','original')) then raise exception 'review ineligible' using errcode='23514'; end if;
   end if;
 end if;
 if TG_TABLE_NAME='publication_snapshots' then
   new.created_at:=now();
   if not knowledge.current_revision(v) or not exists(select 1 from knowledge.revision_receipts r where r.id=new.receipt_id and r.version_id=v and r.content_hash=new.content_hash and r.valid_until>=new.valid_until and r.valid_until>statement_timestamp() and r.content_hash=knowledge.content_digest(v) and r.manifest_hash=knowledge.review_manifest_digest(v) and r.receipt_hash=knowledge.receipt_digest(r.id,r.version_id,r.content_hash,r.manifest_hash,r.reviewer_role,r.issuer_session,r.policy,r.valid_until)) then raise exception 'publication receipt missing or invalid' using errcode='23514'; end if;
   if not exists(select 1 from knowledge.concept_versions where id=v and classification in ('public','licensed','original')) or exists(select 1 from knowledge.revocation_events where version_id=v) or not exists(select 1 from knowledge.claims where version_id=v) or exists(select 1 from knowledge.claims c where c.version_id=v and (c.valid_until<new.valid_until or not knowledge.claim_corroborated(c.id,new.valid_until) or not exists(select 1 from knowledge.verification_decisions d where d.claim_id=c.id and d.disposition='approved' and d.policy_revision='ske-verification-v1') or not exists(select 1 from knowledge.evidence e join knowledge.source_rights r on r.id=e.rights_id where e.claim_id=c.id and e.stance='support' and knowledge.rights_eligible(r.id,new.valid_until)) or exists(select 1 from knowledge.evidence e where e.claim_id=c.id and (e.stance='contradict' or not knowledge.rights_eligible(e.rights_id,new.valid_until))))) then raise exception 'publication ineligible' using errcode='23514'; end if;
 end if;
 if TG_TABLE_NAME='revocation_events' then new.created_at:=now(); end if;
 return new;
end $$;
create function knowledge.guard_rights_write() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 if current_setting('transaction_isolation') <> 'read committed' then raise exception 'read committed required' using errcode='23514'; end if;
 perform pg_advisory_xact_lock(74004::bigint);
 if TG_TABLE_NAME='source_assessments' then
  new.assessed_at:=statement_timestamp();
  if new.disposition='approved' and not exists(select 1 from knowledge.source_rights r where r.id=new.rights_id and r.commercial_allowed and r.territory='global' and r.valid_until>=new.review_until and length(btrim(r.attribution))>0) then raise exception 'rights not independently eligible' using errcode='23514'; end if;
 else new.withdrawn_at:=statement_timestamp(); end if;
 return new;
end $$;
create trigger assess_rights before insert on knowledge.source_assessments for each row execute function knowledge.guard_rights_write();
create trigger withdraw_rights before insert on knowledge.source_rights_withdrawals for each row execute function knowledge.guard_rights_write();
create trigger seal_claim before insert on knowledge.claims for each row execute function knowledge.guard_write();
create trigger seal_evidence before insert on knowledge.evidence for each row execute function knowledge.guard_write();
create trigger review_gate before insert on knowledge.verification_decisions for each row execute function knowledge.guard_write();
create trigger publication_gate before insert on knowledge.publication_snapshots for each row execute function knowledge.guard_write();
create trigger revocation_lock before insert on knowledge.revocation_events for each row execute function knowledge.guard_write();
-- All staff access is internal; no runtime members assigned. Reader stays denied pending GO 08.
do $$
declare t text;
begin
 foreach t in array array['domains','concepts','concept_versions','claims','sources','source_rights','evidence','verification_decisions','relationships','jobs','publication_snapshots','revocation_events','consumer_acknowledgements','source_assessments','source_rights_withdrawals','revision_receipts'] loop
 execute format('alter table knowledge.%I enable row level security',t);
 execute format('alter table knowledge.%I force row level security',t);
 execute format('create policy internal_read on knowledge.%I for select to ske_ingest,ske_review,ske_publish,ske_revoke using (true)',t);
 end loop;
 foreach t in array array['domains','concepts','concept_versions','claims','sources','source_rights','evidence','relationships','jobs'] loop
 execute format('create policy ingest_insert on knowledge.%I for insert to ske_ingest with check (true)',t);
 execute format('grant insert on knowledge.%I to ske_ingest',t);
 end loop;
end $$;
grant select on all tables in schema knowledge to ske_ingest,ske_review,ske_publish,ske_revoke;
create policy rights_read_source on knowledge.sources for select to ske_rights using(true);
create policy rights_read_terms on knowledge.source_rights for select to ske_rights using(true);
create policy rights_read_assessment on knowledge.source_assessments for select to ske_rights using(true);
create policy rights_read_withdrawal on knowledge.source_rights_withdrawals for select to ske_rights using(true);
grant select on knowledge.sources,knowledge.source_rights,knowledge.source_assessments,knowledge.source_rights_withdrawals to ske_rights;
create policy rights_assessment_insert on knowledge.source_assessments for insert to ske_rights with check(assessor_role=current_user);
create policy rights_withdrawal_insert on knowledge.source_rights_withdrawals for insert to ske_rights with check(true);
grant insert on knowledge.source_assessments,knowledge.source_rights_withdrawals to ske_rights;
create policy review_insert on knowledge.verification_decisions for insert to ske_review with check(reviewer_role=current_user);
grant insert on knowledge.verification_decisions to ske_review;
create policy receipt_insert on knowledge.revision_receipts for insert to ske_review with check(reviewer_role=current_user and issuer_session=session_user);
grant insert on knowledge.revision_receipts to ske_review;
create policy publish_insert on knowledge.publication_snapshots for insert to ske_publish with check(publisher_role=current_user);
grant insert on knowledge.publication_snapshots to ske_publish;
create policy revoke_insert on knowledge.revocation_events for insert to ske_revoke with check(true);
grant insert on knowledge.revocation_events to ske_revoke;
grant usage on sequence knowledge.revocation_events_sequence_seq to ske_revoke;
-- No acknowledgement writer until scoped gateway identity and monotonic ack protocol implemented.
revoke all on all tables in schema knowledge from public,anon,authenticated,service_role,ske_read;
revoke all on all sequences in schema knowledge from public,anon,authenticated,service_role,ske_read;
revoke all on all functions in schema knowledge from public,anon,authenticated,service_role,ske_read;
grant execute on function knowledge.guard_write() to ske_ingest,ske_review,ske_publish,ske_revoke;
grant execute on function knowledge.rights_eligible(uuid,timestamptz) to ske_ingest,ske_review,ske_publish,ske_revoke;
grant execute on function knowledge.claim_corroborated(uuid,timestamptz) to ske_ingest,ske_review,ske_publish,ske_revoke;
grant execute on function knowledge.guard_rights_write() to ske_rights;
grant execute on function knowledge.canonical_candidate_json(text,text,text,text,text,text,jsonb,text),knowledge.content_digest(uuid),knowledge.review_manifest_digest(uuid),knowledge.receipt_digest(uuid,uuid,text,text,name,name,text,timestamptz),knowledge.current_revision(uuid) to ske_ingest,ske_review,ske_publish,ske_revoke;
grant execute on function knowledge.guard_version_insert() to ske_ingest;
grant execute on function knowledge.guard_receipt() to ske_review;
reset role;
commit;
