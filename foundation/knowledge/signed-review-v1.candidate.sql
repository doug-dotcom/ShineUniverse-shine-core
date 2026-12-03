-- TGS003 GO02 disposable-only overlay. No private keys or live identities stored.
begin;
set local role ske_owner;
set local search_path=pg_catalog,knowledge;
create table knowledge.reviewer_keys(
 key_id text primary key check(key_id ~ '^[a-z0-9-]{1,80}$'),reviewer name not null,
 generation int not null check(generation>0),fingerprint text not null unique check(fingerprint ~ '^[0-9a-f]{64}$'),
 valid_from_ms bigint not null,valid_until_ms bigint not null check(valid_until_ms>valid_from_ms),
 issued_by name not null default session_user check(issued_by=session_user),
 unique(reviewer,generation),check(reviewer<>issued_by)
);
create table knowledge.reviewer_key_revocations(
 key_id text primary key references knowledge.reviewer_keys,reason text not null check(length(btrim(reason)) between 1 and 1000),
 revoked_at timestamptz not null default clock_timestamp()
);
create table knowledge.signed_reviewer_receipts(
 version_id uuid primary key references knowledge.revision_lineage,
 key_id text not null references knowledge.reviewer_keys,
 envelope jsonb not null check(octet_length(envelope::text)<=12000)
);
do $$ declare t text;begin
 foreach t in array array['reviewer_keys','reviewer_key_revocations','signed_reviewer_receipts'] loop
 execute format('alter table knowledge.%I enable row level security',t);
 execute format('alter table knowledge.%I force row level security',t);
 execute format('create policy reviewer_integrity_read on knowledge.%I for select to ske_review,ske_graph,ske_graph_admin,ske_revoke,ske_publish using(true)',t);
 execute format('grant select on knowledge.%I to ske_review,ske_graph,ske_graph_admin,ske_revoke,ske_publish',t);
 end loop;
end $$;
create policy reviewer_key_issue on knowledge.reviewer_keys for insert to ske_graph_admin with check(issued_by=session_user);
create policy reviewer_key_revoke on knowledge.reviewer_key_revocations for insert to ske_revoke with check(true);
create policy signed_review_issue on knowledge.signed_reviewer_receipts for insert to ske_review with check(true);
grant insert on knowledge.reviewer_keys to ske_graph_admin;
grant insert on knowledge.reviewer_key_revocations to ske_revoke;
grant insert on knowledge.signed_reviewer_receipts to ske_review;
create function knowledge.guard_reviewer_key() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_graph_admin' or new.reviewer=session_user or new.generation<>coalesce((select max(generation)+1 from knowledge.reviewer_keys where reviewer=new.reviewer),1) or new.valid_from_ms>knowledge.now_ms() or new.valid_until_ms<=knowledge.now_ms() or new.valid_until_ms>knowledge.now_ms()+86400000 then raise exception 'reviewer key denied' using errcode='23514';end if;
 return new;
end $$;
create trigger reviewer_key_gate before insert on knowledge.reviewer_keys for each row execute function knowledge.guard_reviewer_key();
create function knowledge.guard_reviewer_key_revocation() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_revoke' then raise exception 'key revocation denied' using errcode='23514';end if;
 new.revoked_at:=clock_timestamp();return new;
end $$;
create trigger reviewer_key_revoke_gate before insert on knowledge.reviewer_key_revocations for each row execute function knowledge.guard_reviewer_key_revocation();
-- Exact independent SQL bindings. Ed25519 is verified in Node, not asserted by SQL.
create function knowledge.signed_review_body(v uuid,k text) returns jsonb language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select jsonb_build_object('contract','ske-individual-review-v1','versionId',a.version_id,'revisionId',knowledge.external_revision_id(a.version_id,a.content_hash),'contentHash',a.content_hash,'evidenceHash',a.evidence_hash,'attestationHash',a.attestation_hash,'receiptId',r.id,'receiptHash',r.receipt_hash,'author',l.author_session,'reviewer',a.reviewer_session,'policy',r.policy,'decision','approved','validUntil',least(floor(extract(epoch from a.valid_until)*1000)::bigint,key.valid_until_ms),'keyId',key.key_id,'keyGeneration',key.generation,'keyFingerprint',key.fingerprint,'synthetic',true,'publishable',false)
 from knowledge.durable_review_attestations a join knowledge.revision_receipts r on r.id=a.receipt_id join knowledge.revision_lineage l on l.version_id=a.version_id join knowledge.reviewer_keys key on key.key_id=k and key.reviewer=a.reviewer_session where a.version_id=v and a.disposition='approved' and l.author_session<>a.reviewer_session
$$;
create function knowledge.signed_review_current(v uuid,until_ms bigint) returns boolean language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select exists(select 1 from knowledge.signed_reviewer_receipts s join knowledge.reviewer_keys k on k.key_id=s.key_id where s.version_id=v and k.valid_from_ms<=knowledge.now_ms() and k.valid_until_ms>knowledge.now_ms() and not exists(select 1 from knowledge.reviewer_key_revocations x where x.key_id=k.key_id) and not exists(select 1 from knowledge.reviewer_keys newer where newer.reviewer=k.reviewer and newer.generation>k.generation) and s.envelope->'body'=knowledge.signed_review_body(v,k.key_id) and (s.envelope->'body'->>'validUntil')::bigint>=until_ms and (s.envelope->'body'->>'validUntil')::bigint>knowledge.now_ms())
$$;
create function knowledge.guard_signed_reviewer_receipt() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_review' or jsonb_typeof(new.envelope)<>'object' or (select count(*) from jsonb_object_keys(new.envelope))<>2 or new.envelope->>'signature' is null or new.envelope->>'signature' !~ '^[0-9a-f]{128}$'
 or new.envelope->'body' is distinct from knowledge.signed_review_body(new.version_id,new.key_id)
 or not exists(select 1 from knowledge.reviewer_keys k where k.key_id=new.key_id and k.reviewer=session_user and k.valid_from_ms<=knowledge.now_ms() and k.valid_until_ms>knowledge.now_ms() and not exists(select 1 from knowledge.reviewer_key_revocations x where x.key_id=k.key_id) and not exists(select 1 from knowledge.reviewer_keys n where n.reviewer=k.reviewer and n.generation>k.generation))
 or knowledge.durable_status(new.version_id)<>'synthetic-approved' then raise exception 'signed reviewer receipt denied' using errcode='23514';end if;
 return new;
end $$;
create trigger signed_reviewer_gate before insert on knowledge.signed_reviewer_receipts for each row execute function knowledge.guard_signed_reviewer_receipt();
create function knowledge.seal_reviewer_receipt(v uuid,k text,e jsonb) returns boolean language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare old knowledge.signed_reviewer_receipts;
begin
 perform pg_advisory_xact_lock(74004::bigint);
 select * into old from knowledge.signed_reviewer_receipts where version_id=v;
 if found then return old.key_id=k and old.envelope=e and knowledge.signed_review_current(v,knowledge.now_ms()) and exists(select 1 from knowledge.reviewer_keys x where x.key_id=k and x.reviewer=session_user);end if;
 insert into knowledge.signed_reviewer_receipts values(v,k,e);return true;
end $$;
create or replace function knowledge.pin_current(p knowledge.reviewed_pins) returns boolean language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select coalesce(p.valid_until_ms>knowledge.now_ms() and p.pin_hash=knowledge.pin_digest(p.app,p.generation,p.version_id,p.receipt_id,p.content_hash,p.evidence_hash,p.attestation_hash,p.valid_until_ms,p.reviewer)
 and exists(select 1 from knowledge.graph_app_grants g where g.app=p.app and g.generation=p.generation and g.active and g.valid_until_ms>=p.valid_until_ms and not exists(select 1 from knowledge.graph_app_grants n where n.app=g.app and n.generation>g.generation))
 and exists(select 1 from knowledge.durable_review_attestations a where a.version_id=p.version_id and a.receipt_id=p.receipt_id and a.content_hash=p.content_hash and a.evidence_hash=p.evidence_hash and a.attestation_hash=p.attestation_hash and floor(extract(epoch from a.valid_until)*1000)>=p.valid_until_ms)
 and knowledge.signed_review_current(p.version_id,p.valid_until_ms) and knowledge.durable_status(p.version_id)='synthetic-approved',false)
$$;
create or replace function knowledge.graph_bundle(p_app text,p_generation int,p_domain text,p_children boolean,p_limit int,p_root text default null,p_exact boolean default false) returns jsonb language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare pins jsonb; edges jsonb; ds jsonb; result jsonb;
begin
 if current_user<>'ske_graph' or not knowledge.graph_app_allowed(p_app,p_generation) or p_limit is null or p_limit<1 or p_limit>20 or p_children is null or p_exact is null or (p_exact and p_root is null) then return null;end if;
 perform pg_advisory_xact_lock(74004::bigint);
 if not knowledge.graph_app_allowed(p_app,p_generation) then return null;end if;
 with recursive scope(domain_key,depth) as (select domain_key,0 from knowledge.domain_links where p_domain is null or domain_key=p_domain union all select d.domain_key,s.depth+1 from knowledge.domain_links d join scope s on d.parent_key=s.domain_key where p_domain is not null and p_children and s.depth<8),
 bounded as materialized(select p.*,co.canonical_key,d.domain_key from knowledge.reviewed_pins p join knowledge.concept_versions v on v.id=p.version_id join knowledge.concepts co on co.id=v.concept_id join knowledge.domains d on d.id=co.domain_id where p.app=p_app and p.generation=p_generation and d.domain_key in(select domain_key from scope) and (not p_exact or co.canonical_key=p_root) order by (co.canonical_key=p_root) desc nulls last,co.canonical_key,p.id limit 100),
 eligible as materialized(select * from bounded b where knowledge.pin_current((select p from knowledge.reviewed_pins p where p.id=b.id)) order by (canonical_key=p_root) desc nulls last,canonical_key,id limit p_limit)
 select coalesce(jsonb_agg(jsonb_build_object('pin',to_jsonb(e),'candidate',ac.payload,'evidenceJson',knowledge.persisted_evidence_json(e.version_id),'reviewerReceipt',(select sr.envelope from knowledge.signed_reviewer_receipts sr where sr.version_id=e.version_id)) order by e.canonical_key),'[]'::jsonb) into pins from eligible e join knowledge.revision_lineage l on l.version_id=e.version_id join knowledge.acquisition_candidates ac on ac.id=l.candidate_id;
 select coalesce(jsonb_agg(to_jsonb(e) order by e.id),'[]'::jsonb) into edges from (select e.* from knowledge.reviewed_edges e where e.app=p_app and e.generation=p_generation and e.from_pin in(select (x->'pin'->>'id')::uuid from jsonb_array_elements(pins) x) and e.to_pin in(select (x->'pin'->>'id')::uuid from jsonb_array_elements(pins) x) and knowledge.edge_current(e) order by e.id limit 100) e;
 select coalesce(jsonb_agg(jsonb_build_object('key',domain_key,'parent',parent_key) order by domain_key),'[]'::jsonb) into ds from knowledge.domain_links;
 result:=jsonb_build_object('app',p_app,'generation',p_generation,'nowMs',knowledge.now_ms(),'pins',pins,'edges',edges,'domains',ds,'synthetic',true);
 if octet_length(result::text)>524288 then return null;end if;return result;
end $$;
-- No legacy publication via the signed-review overlay. Separate release authority remains held.
create function knowledge.guard_signed_publication() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin raise exception 'signed-review candidate publication held' using errcode='23514';end $$;
create trigger signed_publication_hold before insert on knowledge.publication_snapshots for each row execute function knowledge.guard_signed_publication();
revoke all on knowledge.reviewer_keys,knowledge.reviewer_key_revocations,knowledge.signed_reviewer_receipts from public,anon,authenticated,service_role,ske_read,ske_ingest,ske_queue,ske_doom_store,ske_rights;
revoke all on function knowledge.guard_reviewer_key(),knowledge.guard_reviewer_key_revocation(),knowledge.signed_review_body(uuid,text),knowledge.signed_review_current(uuid,bigint),knowledge.guard_signed_reviewer_receipt(),knowledge.seal_reviewer_receipt(uuid,text,jsonb),knowledge.guard_signed_publication() from public,anon,authenticated,service_role,ske_read;
grant execute on function knowledge.guard_reviewer_key() to ske_graph_admin;
grant execute on function knowledge.guard_reviewer_key_revocation() to ske_revoke;
grant execute on function knowledge.signed_review_body(uuid,text),knowledge.signed_review_current(uuid,bigint) to ske_review,ske_graph;
grant execute on function knowledge.external_revision_id(uuid,text) to ske_review;
grant execute on function knowledge.guard_signed_reviewer_receipt(),knowledge.seal_reviewer_receipt(uuid,text,jsonb) to ske_review;
grant execute on function knowledge.guard_signed_publication() to ske_publish;
reset role;
commit;
