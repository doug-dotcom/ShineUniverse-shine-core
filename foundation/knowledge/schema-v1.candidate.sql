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
-- GO 04: independent per-asset rights admission, distinct from source reliability.
create table knowledge.source_assessments(
 rights_id uuid primary key references knowledge.source_rights,
 reliability text not null check(reliability in ('primary','peer_reviewed','institutional','secondary','unverified')),
 licence_class text not null check(licence_class in ('cc0','cc-by','public-domain','written-permission','original','unknown','restricted','cc-by-nc','cc-by-nd','cc-by-sa')),
 asset_scope text not null check(length(btrim(asset_scope)) between 1 and 1000),
 terms_uri text not null check(terms_uri ~ '^https://[^/@[:space:]]+(/[^[:space:]]*)?(id uuid primary key, claim_id uuid not null references knowledge.claims, source_id uuid not null references knowledge.sources, rights_id uuid not null, locator text not null check(length(locator) between 1 and 1000), stance text not null check(stance in ('support','contradict')), integrity_hash text not null check(integrity_hash ~ '^[0-9a-f]{64}$'), foreign key(source_id,rights_id) references knowledge.source_rights(source_id,id), unique(claim_id,source_id,locator,stance));
create table knowledge.verification_decisions(id uuid primary key, claim_id uuid not null unique references knowledge.claims, reviewer_role name not null default current_user check(reviewer_role='ske_review'), disposition text not null check(disposition in ('approved','rejected')), reason text not null check(length(reason) between 1 and 2000), policy_revision text not null, reviewed_at timestamptz not null default now());
create table knowledge.relationships(id uuid primary key, from_concept uuid not null references knowledge.concepts, to_concept uuid not null references knowledge.concepts, evidence_id uuid not null references knowledge.evidence, edge_type text not null check(edge_type in ('related','broader','narrower','analogy')), check(from_concept<>to_concept), unique(from_concept,to_concept,edge_type));
create table knowledge.jobs(id uuid primary key, principal text not null, idempotency_key text not null, payload_hash text not null check(payload_hash ~ '^[0-9a-f]{64}$'), state text not null default 'queued' check(state in ('queued','quarantined')), attempts integer not null default 0 check(attempts=0), paid_cost numeric not null default 0 check(paid_cost=0), unique(principal,idempotency_key));
create table knowledge.publication_snapshots(id uuid primary key, version_id uuid not null references knowledge.concept_versions, app_id text not null check(app_id='doom'), audience text not null check(audience='public'), territory text not null check(territory='global'), content_hash text not null check(content_hash ~ '^[0-9a-f]{64}$'), valid_until timestamptz not null, publisher_role name not null default current_user check(publisher_role='ske_publish'), created_at timestamptz not null default now(), unique(version_id,app_id,audience,content_hash), check(valid_until>created_at and valid_until<=created_at+interval '1 day'));
create table knowledge.revocation_events(sequence bigint generated always as identity primary key, version_id uuid not null references knowledge.concept_versions, reason text not null check(reason in ('withdrawn','stale','disputed','rights','superseded')), created_at timestamptz not null default now());
create table knowledge.consumer_acknowledgements(app_id text not null check(app_id='doom'), sequence bigint not null references knowledge.revocation_events(sequence), acknowledged_at timestamptz not null default now(), primary key(app_id,sequence));
-- Serialise per-version append/review/publish/revoke; immutable grants, no updates/deletes.
-- Once a review exists the entire version's claim/evidence set is sealed.
create function knowledge.rights_eligible(p_id uuid,p_until timestamptz) returns boolean language sql volatile security invoker set search_path=pg_catalog,knowledge as $
 select exists(select 1 from knowledge.source_rights r join knowledge.source_assessments a on a.rights_id=r.id where r.id=p_id and r.commercial_allowed and r.territory='global' and length(btrim(r.attribution))>0 and r.valid_until>=p_until and r.valid_until>statement_timestamp() and a.disposition='approved' and a.review_until>=p_until and a.review_until>statement_timestamp() and not exists(select 1 from knowledge.source_rights_withdrawals w where w.rights_id=r.id))
$;
create function knowledge.guard_write() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare v uuid;
begin
 if current_setting('transaction_isolation') <> 'read committed' then raise exception 'read committed required' using errcode='23514'; end if;
 if TG_TABLE_NAME='claims' then v:=new.version_id;
 elsif TG_TABLE_NAME in ('evidence','verification_decisions') then select version_id into v from knowledge.claims where id=new.claim_id;
 else v:=new.version_id; end if;
 if v is null then raise exception 'missing version' using errcode='23514'; end if;
 perform pg_advisory_xact_lock(hashtextextended(v::text,0));
 -- Rights withdrawals and reviews/publications share a lock, preventing new eligibility after a committed withdrawal.
 perform pg_advisory_xact_lock(74004::bigint);
 if TG_TABLE_NAME in ('claims','evidence') and exists(select 1 from knowledge.verification_decisions d join knowledge.claims c on c.id=d.claim_id where c.version_id=v) then raise exception 'sealed version' using errcode='23514'; end if;
 if TG_TABLE_NAME='verification_decisions' then
   new.reviewed_at:=now();
   if new.disposition='approved' then
   if not exists(select 1 from knowledge.evidence e join knowledge.source_rights r on r.id=e.rights_id where e.claim_id=new.claim_id and e.stance='support' and knowledge.rights_eligible(r.id,statement_timestamp())) or exists(select 1 from knowledge.evidence e where e.claim_id=new.claim_id and (e.stance='contradict' or not knowledge.rights_eligible(e.rights_id,statement_timestamp()))) then raise exception 'missing eligible support or unresolved contradiction' using errcode='23514'; end if;
   if not exists(select 1 from knowledge.claims c join knowledge.concept_versions cv on cv.id=c.version_id where c.id=new.claim_id and c.valid_until>now() and cv.author_role<>current_user and cv.classification in ('public','licensed','original')) then raise exception 'review ineligible' using errcode='23514'; end if;
   end if;
 end if;
 if TG_TABLE_NAME='publication_snapshots' then
   new.created_at:=now();
   if not exists(select 1 from knowledge.concept_versions where id=v and classification in ('public','licensed','original')) or exists(select 1 from knowledge.revocation_events where version_id=v) or not exists(select 1 from knowledge.claims where version_id=v) or exists(select 1 from knowledge.claims c where c.version_id=v and (c.valid_until<new.valid_until or not exists(select 1 from knowledge.verification_decisions d where d.claim_id=c.id and d.disposition='approved') or not exists(select 1 from knowledge.evidence e join knowledge.source_rights r on r.id=e.rights_id where e.claim_id=c.id and e.stance='support' and knowledge.rights_eligible(r.id,new.valid_until)) or exists(select 1 from knowledge.evidence e where e.claim_id=c.id and (e.stance='contradict' or not knowledge.rights_eligible(e.rights_id,new.valid_until))))) then raise exception 'publication ineligible' using errcode='23514'; end if;
 end if;
 if TG_TABLE_NAME='revocation_events' then new.created_at:=now(); end if;
 return new;
end $$;
create function knowledge.guard_rights_write() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $
begin
 if current_setting('transaction_isolation') <> 'read committed' then raise exception 'read committed required' using errcode='23514'; end if;
 perform pg_advisory_xact_lock(74004::bigint);
 if TG_TABLE_NAME='source_assessments' then
  new.assessed_at:=statement_timestamp();
  if new.disposition='approved' and not exists(select 1 from knowledge.source_rights r where r.id=new.rights_id and r.commercial_allowed and r.territory='global' and r.valid_until>=new.review_until and length(btrim(r.attribution))>0) then raise exception 'rights not independently eligible' using errcode='23514'; end if;
 else new.withdrawn_at:=statement_timestamp(); end if;
 return new;
end $;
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
 foreach t in array array['domains','concepts','concept_versions','claims','sources','source_rights','evidence','verification_decisions','relationships','jobs','publication_snapshots','revocation_events','consumer_acknowledgements','source_assessments','source_rights_withdrawals'] loop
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
grant execute on function knowledge.guard_rights_write() to ske_rights;
reset role;
commit;
 and length(terms_uri)<=2048),
 proof_hash text not null check(proof_hash ~ '^[0-9a-f]{64}(id uuid primary key, claim_id uuid not null references knowledge.claims, source_id uuid not null references knowledge.sources, rights_id uuid not null, locator text not null check(length(locator) between 1 and 1000), stance text not null check(stance in ('support','contradict')), integrity_hash text not null check(integrity_hash ~ '^[0-9a-f]{64}$'), foreign key(source_id,rights_id) references knowledge.source_rights(source_id,id), unique(claim_id,source_id,locator,stance));
create table knowledge.verification_decisions(id uuid primary key, claim_id uuid not null unique references knowledge.claims, reviewer_role name not null default current_user check(reviewer_role='ske_review'), disposition text not null check(disposition in ('approved','rejected')), reason text not null check(length(reason) between 1 and 2000), policy_revision text not null, reviewed_at timestamptz not null default now());
create table knowledge.relationships(id uuid primary key, from_concept uuid not null references knowledge.concepts, to_concept uuid not null references knowledge.concepts, evidence_id uuid not null references knowledge.evidence, edge_type text not null check(edge_type in ('related','broader','narrower','analogy')), check(from_concept<>to_concept), unique(from_concept,to_concept,edge_type));
create table knowledge.jobs(id uuid primary key, principal text not null, idempotency_key text not null, payload_hash text not null check(payload_hash ~ '^[0-9a-f]{64}$'), state text not null default 'queued' check(state in ('queued','quarantined')), attempts integer not null default 0 check(attempts=0), paid_cost numeric not null default 0 check(paid_cost=0), unique(principal,idempotency_key));
create table knowledge.publication_snapshots(id uuid primary key, version_id uuid not null references knowledge.concept_versions, app_id text not null check(app_id='doom'), audience text not null check(audience='public'), territory text not null check(territory='global'), content_hash text not null check(content_hash ~ '^[0-9a-f]{64}$'), valid_until timestamptz not null, publisher_role name not null default current_user check(publisher_role='ske_publish'), created_at timestamptz not null default now(), unique(version_id,app_id,audience,content_hash), check(valid_until>created_at and valid_until<=created_at+interval '1 day'));
create table knowledge.revocation_events(sequence bigint generated always as identity primary key, version_id uuid not null references knowledge.concept_versions, reason text not null check(reason in ('withdrawn','stale','disputed','rights','superseded')), created_at timestamptz not null default now());
create table knowledge.consumer_acknowledgements(app_id text not null check(app_id='doom'), sequence bigint not null references knowledge.revocation_events(sequence), acknowledged_at timestamptz not null default now(), primary key(app_id,sequence));
-- Serialise per-version append/review/publish/revoke; immutable grants, no updates/deletes.
-- Once a review exists the entire version's claim/evidence set is sealed.
create function knowledge.guard_write() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare v uuid;
begin
 if current_setting('transaction_isolation') <> 'read committed' then raise exception 'read committed required' using errcode='23514'; end if;
 if TG_TABLE_NAME='claims' then v:=new.version_id;
 elsif TG_TABLE_NAME in ('evidence','verification_decisions') then select version_id into v from knowledge.claims where id=new.claim_id;
 else v:=new.version_id; end if;
 if v is null then raise exception 'missing version' using errcode='23514'; end if;
 perform pg_advisory_xact_lock(hashtextextended(v::text,0));
 if TG_TABLE_NAME in ('claims','evidence') and exists(select 1 from knowledge.verification_decisions d join knowledge.claims c on c.id=d.claim_id where c.version_id=v) then raise exception 'sealed version' using errcode='23514'; end if;
 if TG_TABLE_NAME='verification_decisions' then
   new.reviewed_at:=now();
   if new.disposition='approved' then
   if not exists(select 1 from knowledge.evidence e join knowledge.source_rights r on r.id=e.rights_id where e.claim_id=new.claim_id and e.stance='support' and r.commercial_allowed and r.territory='global' and r.valid_until>now()) or exists(select 1 from knowledge.evidence e where e.claim_id=new.claim_id and e.stance='contradict') then raise exception 'missing eligible support or unresolved contradiction' using errcode='23514'; end if;
   if not exists(select 1 from knowledge.claims c join knowledge.concept_versions cv on cv.id=c.version_id where c.id=new.claim_id and c.valid_until>now() and cv.author_role<>current_user and cv.classification in ('public','licensed','original')) then raise exception 'review ineligible' using errcode='23514'; end if;
   end if;
 end if;
 if TG_TABLE_NAME='publication_snapshots' then
   new.created_at:=now();
   if not exists(select 1 from knowledge.concept_versions where id=v and classification in ('public','licensed','original')) or exists(select 1 from knowledge.revocation_events where version_id=v) or not exists(select 1 from knowledge.claims where version_id=v) or exists(select 1 from knowledge.claims c where c.version_id=v and (c.valid_until<new.valid_until or not exists(select 1 from knowledge.verification_decisions d where d.claim_id=c.id and d.disposition='approved') or not exists(select 1 from knowledge.evidence e join knowledge.source_rights r on r.id=e.rights_id where e.claim_id=c.id and e.stance='support' and r.commercial_allowed and r.territory=new.territory and r.valid_until>=new.valid_until) or exists(select 1 from knowledge.evidence e where e.claim_id=c.id and e.stance='contradict'))) then raise exception 'publication ineligible' using errcode='23514'; end if;
 end if;
 if TG_TABLE_NAME='revocation_events' then new.created_at:=now(); end if;
 return new;
end $$;
create trigger seal_claim before insert on knowledge.claims for each row execute function knowledge.guard_write();
create trigger seal_evidence before insert on knowledge.evidence for each row execute function knowledge.guard_write();
create trigger review_gate before insert on knowledge.verification_decisions for each row execute function knowledge.guard_write();
create trigger publication_gate before insert on knowledge.publication_snapshots for each row execute function knowledge.guard_write();
create trigger revocation_lock before insert on knowledge.revocation_events for each row execute function knowledge.guard_write();
-- All staff access is internal; no runtime members assigned. Reader stays denied pending GO 08.
do $$
declare t text;
begin
 foreach t in array array['domains','concepts','concept_versions','claims','sources','source_rights','evidence','verification_decisions','relationships','jobs','publication_snapshots','revocation_events','consumer_acknowledgements'] loop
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
create policy review_insert on knowledge.verification_decisions for insert to ske_review with check(reviewer_role=current_user);
grant insert on knowledge.verification_decisions to ske_review;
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
reset role;
commit;
),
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
 check(disposition<>'approved' or (reliability in ('primary','peer_reviewed','institutional') and licence_class in ('cc0','cc-by','public-domain','written-permission','original') and acquisition_allowed and adaptation_allowed and redistribution_allowed and third_party_cleared and attribution_checked))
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
create table knowledge.publication_snapshots(id uuid primary key, version_id uuid not null references knowledge.concept_versions, app_id text not null check(app_id='doom'), audience text not null check(audience='public'), territory text not null check(territory='global'), content_hash text not null check(content_hash ~ '^[0-9a-f]{64}$'), valid_until timestamptz not null, publisher_role name not null default current_user check(publisher_role='ske_publish'), created_at timestamptz not null default now(), unique(version_id,app_id,audience,content_hash), check(valid_until>created_at and valid_until<=created_at+interval '1 day'));
create table knowledge.revocation_events(sequence bigint generated always as identity primary key, version_id uuid not null references knowledge.concept_versions, reason text not null check(reason in ('withdrawn','stale','disputed','rights','superseded')), created_at timestamptz not null default now());
create table knowledge.consumer_acknowledgements(app_id text not null check(app_id='doom'), sequence bigint not null references knowledge.revocation_events(sequence), acknowledged_at timestamptz not null default now(), primary key(app_id,sequence));
-- Serialise per-version append/review/publish/revoke; immutable grants, no updates/deletes.
-- Once a review exists the entire version's claim/evidence set is sealed.
create function knowledge.guard_write() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare v uuid;
begin
 if current_setting('transaction_isolation') <> 'read committed' then raise exception 'read committed required' using errcode='23514'; end if;
 if TG_TABLE_NAME='claims' then v:=new.version_id;
 elsif TG_TABLE_NAME in ('evidence','verification_decisions') then select version_id into v from knowledge.claims where id=new.claim_id;
 else v:=new.version_id; end if;
 if v is null then raise exception 'missing version' using errcode='23514'; end if;
 perform pg_advisory_xact_lock(hashtextextended(v::text,0));
 if TG_TABLE_NAME in ('claims','evidence') and exists(select 1 from knowledge.verification_decisions d join knowledge.claims c on c.id=d.claim_id where c.version_id=v) then raise exception 'sealed version' using errcode='23514'; end if;
 if TG_TABLE_NAME='verification_decisions' then
   new.reviewed_at:=now();
   if new.disposition='approved' then
   if not exists(select 1 from knowledge.evidence e join knowledge.source_rights r on r.id=e.rights_id where e.claim_id=new.claim_id and e.stance='support' and r.commercial_allowed and r.territory='global' and r.valid_until>now()) or exists(select 1 from knowledge.evidence e where e.claim_id=new.claim_id and e.stance='contradict') then raise exception 'missing eligible support or unresolved contradiction' using errcode='23514'; end if;
   if not exists(select 1 from knowledge.claims c join knowledge.concept_versions cv on cv.id=c.version_id where c.id=new.claim_id and c.valid_until>now() and cv.author_role<>current_user and cv.classification in ('public','licensed','original')) then raise exception 'review ineligible' using errcode='23514'; end if;
   end if;
 end if;
 if TG_TABLE_NAME='publication_snapshots' then
   new.created_at:=now();
   if not exists(select 1 from knowledge.concept_versions where id=v and classification in ('public','licensed','original')) or exists(select 1 from knowledge.revocation_events where version_id=v) or not exists(select 1 from knowledge.claims where version_id=v) or exists(select 1 from knowledge.claims c where c.version_id=v and (c.valid_until<new.valid_until or not exists(select 1 from knowledge.verification_decisions d where d.claim_id=c.id and d.disposition='approved') or not exists(select 1 from knowledge.evidence e join knowledge.source_rights r on r.id=e.rights_id where e.claim_id=c.id and e.stance='support' and r.commercial_allowed and r.territory=new.territory and r.valid_until>=new.valid_until) or exists(select 1 from knowledge.evidence e where e.claim_id=c.id and e.stance='contradict'))) then raise exception 'publication ineligible' using errcode='23514'; end if;
 end if;
 if TG_TABLE_NAME='revocation_events' then new.created_at:=now(); end if;
 return new;
end $$;
create trigger seal_claim before insert on knowledge.claims for each row execute function knowledge.guard_write();
create trigger seal_evidence before insert on knowledge.evidence for each row execute function knowledge.guard_write();
create trigger review_gate before insert on knowledge.verification_decisions for each row execute function knowledge.guard_write();
create trigger publication_gate before insert on knowledge.publication_snapshots for each row execute function knowledge.guard_write();
create trigger revocation_lock before insert on knowledge.revocation_events for each row execute function knowledge.guard_write();
-- All staff access is internal; no runtime members assigned. Reader stays denied pending GO 08.
do $$
declare t text;
begin
 foreach t in array array['domains','concepts','concept_versions','claims','sources','source_rights','evidence','verification_decisions','relationships','jobs','publication_snapshots','revocation_events','consumer_acknowledgements'] loop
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
create policy review_insert on knowledge.verification_decisions for insert to ske_review with check(reviewer_role=current_user);
grant insert on knowledge.verification_decisions to ske_review;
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
reset role;
commit;
