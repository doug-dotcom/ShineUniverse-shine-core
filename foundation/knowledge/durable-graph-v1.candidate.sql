-- TGS-002 GO 05 disposable candidate. No hosted install, runtime credentials or external app role.
begin;
create role ske_graph_admin nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
create role ske_graph nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
grant usage on schema knowledge to ske_graph_admin,ske_graph;
set local role ske_owner;
set local search_path=pg_catalog,knowledge;
create table knowledge.domain_links(
 domain_key text primary key references knowledge.domains(domain_key),
 parent_key text references knowledge.domain_links(domain_key), check(parent_key is distinct from domain_key)
);
create table knowledge.graph_app_grants(
 app text not null check(app in ('doom','shine-ai')),
 generation int not null check(generation>0),
 principal name not null, active boolean not null, valid_until_ms bigint not null,
 issuer name not null default session_user check(issuer=session_user),
 primary key(app,generation)
);
create table knowledge.reviewed_pins(
 id uuid primary key default gen_random_uuid(), app text not null, generation int not null,
 version_id uuid not null references knowledge.revision_lineage,
 receipt_id uuid not null, content_hash text not null, evidence_hash text not null, attestation_hash text not null,
 valid_until_ms bigint not null, reviewer name not null default session_user check(reviewer=session_user),
 pin_hash text not null check(pin_hash ~ '^[0-9a-f]{64}$'),
 foreign key(app,generation) references knowledge.graph_app_grants,
 foreign key(receipt_id,version_id,content_hash) references knowledge.revision_receipts(id,version_id,content_hash),
 unique(app,generation,version_id),unique(id,app,generation),unique(pin_hash)
);
create table knowledge.reviewed_edges(
 id uuid primary key default gen_random_uuid(), app text not null,generation int not null,
 from_pin uuid not null,to_pin uuid not null,edge_type text not null check(edge_type in ('related','broader','narrower','analogy')),
 rationale text not null check(length(btrim(rationale)) between 1 and 2000),
 reviewer name not null default session_user check(reviewer=session_user),
 valid_until_ms bigint not null,edge_hash text not null check(edge_hash ~ '^[0-9a-f]{64}$'),
 foreign key(from_pin,app,generation) references knowledge.reviewed_pins(id,app,generation),
 foreign key(to_pin,app,generation) references knowledge.reviewed_pins(id,app,generation),
 check(from_pin<>to_pin),unique(app,generation,from_pin,to_pin,edge_type),unique(edge_hash)
);
create table knowledge.edge_withdrawals(
 edge_id uuid primary key references knowledge.reviewed_edges,
 reason text not null check(length(btrim(reason)) between 1 and 1000),
 withdrawn_at timestamptz not null default clock_timestamp()
);
create index ske_domain_parent_idx on knowledge.domain_links(parent_key);
create index ske_pin_app_generation_idx on knowledge.reviewed_pins(app,generation,version_id);
create index ske_edge_from_idx on knowledge.reviewed_edges(app,generation,from_pin,to_pin);
do $$ declare t text; begin
 foreach t in array array['domain_links','graph_app_grants','reviewed_pins','reviewed_edges','edge_withdrawals'] loop
 execute format('alter table knowledge.%I enable row level security',t);
 execute format('alter table knowledge.%I force row level security',t);
 execute format('create policy graph_staff_read on knowledge.%I for select to ske_review,ske_revoke using(true)',t);
 execute format('grant select on knowledge.%I to ske_review,ske_revoke',t);
 end loop;
end $$;
create policy domain_admin_read on knowledge.domain_links for select to ske_graph_admin using(true);
create policy domain_admin_insert on knowledge.domain_links for insert to ske_graph_admin with check(true);
create policy grant_admin_read on knowledge.graph_app_grants for select to ske_graph_admin using(true);
create policy grant_admin_insert on knowledge.graph_app_grants for insert to ske_graph_admin with check(issuer=session_user);
grant select,insert on knowledge.domain_links,knowledge.graph_app_grants to ske_graph_admin;
create policy graph_admin_domains on knowledge.domains for select to ske_graph_admin using(true);
grant select on knowledge.domains to ske_graph_admin;
create policy graph_grant_read on knowledge.graph_app_grants for select to ske_graph using(true);
create policy graph_domain_read on knowledge.domain_links for select to ske_graph using(true);
grant select on knowledge.graph_app_grants,knowledge.domain_links to ske_graph;
-- The graph role is a trusted internal executor. Only scoped bundle output may leave it.
do $$ declare t text; begin
 foreach t in array array['domains','concepts','concept_versions','claims','sources','source_rights','source_assessments','source_rights_withdrawals','evidence','verification_decisions','revision_receipts','revocation_events','revision_lineage','claim_bindings','durable_review_attestations','acquisition_candidates'] loop
 execute format('create policy graph_internal_read on knowledge.%I for select to ske_graph using(true)',t);
 execute format('grant select on knowledge.%I to ske_graph',t);
 end loop;
end $$;
create function knowledge.graph_app_allowed(p_app text,p_generation int) returns boolean language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select exists(select 1 from knowledge.graph_app_grants g where g.app=p_app and g.generation=p_generation and g.principal=session_user and g.active and g.valid_until_ms>knowledge.now_ms() and not exists(select 1 from knowledge.graph_app_grants newer where newer.app=g.app and newer.generation>g.generation))
$$;
create policy graph_pin_scoped on knowledge.reviewed_pins for select to ske_graph using(knowledge.graph_app_allowed(app,generation));
create policy graph_edge_scoped on knowledge.reviewed_edges for select to ske_graph using(knowledge.graph_app_allowed(app,generation));
create policy graph_withdrawal_scoped on knowledge.edge_withdrawals for select to ske_graph using(exists(select 1 from knowledge.reviewed_edges e where e.id=edge_id));
grant select on knowledge.reviewed_pins,knowledge.reviewed_edges,knowledge.edge_withdrawals to ske_graph;
create policy pin_review_insert on knowledge.reviewed_pins for insert to ske_review with check(reviewer=session_user);
create policy edge_review_insert on knowledge.reviewed_edges for insert to ske_review with check(reviewer=session_user);
create policy edge_revoke_insert on knowledge.edge_withdrawals for insert to ske_revoke with check(true);
grant insert on knowledge.reviewed_pins,knowledge.reviewed_edges to ske_review;
grant insert on knowledge.edge_withdrawals to ske_revoke;
create function knowledge.guard_domain_link() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare p text; depth int:=0;
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_graph_admin' or (select count(*) from knowledge.domain_links)>=100 then raise exception 'domain bound' using errcode='23514';end if;
 p:=new.parent_key;
 while p is not null loop
  depth:=depth+1;
  if p=new.domain_key or depth>8 then raise exception 'domain cycle or depth' using errcode='23514';end if;
  select parent_key into p from knowledge.domain_links where domain_key=p;
  if not found then raise exception 'unknown parent' using errcode='23514';end if;
 end loop;return new;
end $$;
create trigger domain_link_gate before insert on knowledge.domain_links for each row execute function knowledge.guard_domain_link();
create function knowledge.guard_graph_grant() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_graph_admin' or new.generation<>coalesce((select max(generation)+1 from knowledge.graph_app_grants where app=new.app),1) or new.valid_until_ms<=knowledge.now_ms() or new.valid_until_ms>knowledge.now_ms()+86400000 then raise exception 'invalid app grant' using errcode='23514';end if;return new;
end $$;
create trigger graph_grant_gate before insert on knowledge.graph_app_grants for each row execute function knowledge.guard_graph_grant();
create function knowledge.pin_digest(p_app text,p_generation int,p_version uuid,p_receipt uuid,p_content text,p_evidence text,p_attestation text,p_until bigint,p_actor name) returns text language sql immutable security invoker set search_path=pg_catalog,knowledge as $$
 select encode(sha256(convert_to(jsonb_build_array('ske-pin-v1',p_app,p_generation,p_version::text,p_receipt::text,p_content,p_evidence,p_attestation,p_until,p_actor::text,'en-AU','global','metric','public','general')::text,'UTF8')),'hex')
$$;
create function knowledge.pin_current(p knowledge.reviewed_pins) returns boolean language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select coalesce(p.valid_until_ms>knowledge.now_ms() and p.pin_hash=knowledge.pin_digest(p.app,p.generation,p.version_id,p.receipt_id,p.content_hash,p.evidence_hash,p.attestation_hash,p.valid_until_ms,p.reviewer)
 and exists(select 1 from knowledge.graph_app_grants g where g.app=p.app and g.generation=p.generation and g.active and g.valid_until_ms>=p.valid_until_ms and not exists(select 1 from knowledge.graph_app_grants n where n.app=g.app and n.generation>g.generation))
 and exists(select 1 from knowledge.durable_review_attestations a where a.version_id=p.version_id and a.receipt_id=p.receipt_id and a.content_hash=p.content_hash and a.evidence_hash=p.evidence_hash and a.attestation_hash=p.attestation_hash and floor(extract(epoch from a.valid_until)*1000)>=p.valid_until_ms)
 and knowledge.durable_status(p.version_id)='synthetic-approved',false)
$$;
create function knowledge.guard_reviewed_pin() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_review' or not knowledge.pin_current(new) or new.valid_until_ms>knowledge.now_ms()+3600000 or not exists(select 1 from knowledge.revision_lineage l join knowledge.concept_versions v on v.id=l.version_id join knowledge.concepts c on c.id=v.concept_id join knowledge.domains d on d.id=c.domain_id join knowledge.domain_links dl on dl.domain_key=d.domain_key where l.version_id=new.version_id and l.author_session<>session_user) then raise exception 'pin ineligible' using errcode='23514';end if;return new;
end $$;
create trigger reviewed_pin_gate before insert on knowledge.reviewed_pins for each row execute function knowledge.guard_reviewed_pin();
create function knowledge.pin_revision(p_app text,p_generation int,p_version uuid,p_until bigint) returns uuid language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare x knowledge.reviewed_pins; a knowledge.durable_review_attestations;
begin
 perform pg_advisory_xact_lock(74004::bigint);
 select * into x from knowledge.reviewed_pins where app=p_app and generation=p_generation and version_id=p_version;
 if found then if x.valid_until_ms<>p_until or x.reviewer<>session_user or not knowledge.pin_current(x) then raise exception 'pin replay conflict' using errcode='23514';end if;return x.id;end if;
 select * into a from knowledge.durable_review_attestations where version_id=p_version;
 if not found then raise exception 'review absent' using errcode='23514';end if;
 insert into knowledge.reviewed_pins(app,generation,version_id,receipt_id,content_hash,evidence_hash,attestation_hash,valid_until_ms,pin_hash)
 values(p_app,p_generation,p_version,a.receipt_id,a.content_hash,a.evidence_hash,a.attestation_hash,p_until,knowledge.pin_digest(p_app,p_generation,p_version,a.receipt_id,a.content_hash,a.evidence_hash,a.attestation_hash,p_until,session_user)) returning * into x;return x.id;
end $$;
create function knowledge.edge_digest(p_app text,p_generation int,p_from uuid,p_to uuid,p_type text,p_reason text,p_until bigint,p_actor name,p_from_hash text,p_to_hash text) returns text language sql immutable security invoker set search_path=pg_catalog,knowledge as $$
 select encode(sha256(convert_to(jsonb_build_array('ske-editorial-edge-v1',p_app,p_generation,p_from::text,p_to::text,p_type,p_reason,p_until,p_actor::text,p_from_hash,p_to_hash,false)::text,'UTF8')),'hex')
$$;
create function knowledge.edge_current(e knowledge.reviewed_edges) returns boolean language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select coalesce(e.valid_until_ms>knowledge.now_ms() and not exists(select 1 from knowledge.edge_withdrawals w where w.edge_id=e.id) and exists(select 1 from knowledge.reviewed_pins a join knowledge.reviewed_pins b on b.id=e.to_pin where a.id=e.from_pin and a.app=e.app and b.app=e.app and a.generation=e.generation and b.generation=e.generation and a.version_id<>b.version_id and knowledge.pin_current(a) and knowledge.pin_current(b) and e.valid_until_ms<=least(a.valid_until_ms,b.valid_until_ms) and e.edge_hash=knowledge.edge_digest(e.app,e.generation,e.from_pin,e.to_pin,e.edge_type,e.rationale,e.valid_until_ms,e.reviewer,a.pin_hash,b.pin_hash)),false)
$$;
create function knowledge.guard_reviewed_edge() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_review' or not knowledge.edge_current(new) or exists(select 1 from knowledge.reviewed_pins p join knowledge.revision_lineage l on l.version_id=p.version_id where p.id in(new.from_pin,new.to_pin) and l.author_session=session_user) then raise exception 'edge review ineligible' using errcode='23514';end if;return new;
end $$;
create trigger reviewed_edge_gate before insert on knowledge.reviewed_edges for each row execute function knowledge.guard_reviewed_edge();
create function knowledge.review_edge(p_app text,p_generation int,p_from uuid,p_to uuid,p_type text,p_reason text,p_until bigint) returns uuid language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare x knowledge.reviewed_edges; a knowledge.reviewed_pins; b knowledge.reviewed_pins;
begin
 perform pg_advisory_xact_lock(74004::bigint);
 select * into x from knowledge.reviewed_edges where app=p_app and generation=p_generation and from_pin=p_from and to_pin=p_to and edge_type=p_type;
 if found then if x.rationale<>p_reason or x.valid_until_ms<>p_until or x.reviewer<>session_user or not knowledge.edge_current(x) then raise exception 'edge replay conflict' using errcode='23514';end if;return x.id;end if;
 select * into a from knowledge.reviewed_pins where id=p_from;select * into b from knowledge.reviewed_pins where id=p_to;
 insert into knowledge.reviewed_edges(app,generation,from_pin,to_pin,edge_type,rationale,valid_until_ms,edge_hash) values(p_app,p_generation,p_from,p_to,p_type,p_reason,p_until,knowledge.edge_digest(p_app,p_generation,p_from,p_to,p_type,p_reason,p_until,session_user,a.pin_hash,b.pin_hash)) returning * into x;return x.id;
end $$;
-- Bounded domain search and graph materialisation. No untrusted direct SQL, no public endpoint.
create function knowledge.guard_edge_withdrawal() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_revoke' then raise exception 'withdrawal denied' using errcode='23514';end if;
 new.withdrawn_at:=clock_timestamp();return new;
end $$;
create trigger graph_edge_withdrawal_gate before insert on knowledge.edge_withdrawals for each row execute function knowledge.guard_edge_withdrawal();
create function knowledge.graph_bundle(p_app text,p_generation int,p_domain text,p_children boolean,p_limit int,p_root text default null,p_exact boolean default false) returns jsonb language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare pins jsonb; edges jsonb; ds jsonb; result jsonb;
begin
 if current_user<>'ske_graph' or not knowledge.graph_app_allowed(p_app,p_generation) or p_limit is null or p_limit<1 or p_limit>20 or p_children is null or p_exact is null or (p_exact and p_root is null) then return null;end if;
 perform pg_advisory_xact_lock(74004::bigint);
 if not knowledge.graph_app_allowed(p_app,p_generation) then return null;end if;
 with recursive scope(domain_key,depth) as (select domain_key,0 from knowledge.domain_links where p_domain is null or domain_key=p_domain union all select d.domain_key,s.depth+1 from knowledge.domain_links d join scope s on d.parent_key=s.domain_key where p_domain is not null and p_children and s.depth<8),
 bounded as materialized(select p.*,co.canonical_key,d.domain_key from knowledge.reviewed_pins p join knowledge.concept_versions v on v.id=p.version_id join knowledge.concepts co on co.id=v.concept_id join knowledge.domains d on d.id=co.domain_id where p.app=p_app and p.generation=p_generation and d.domain_key in(select domain_key from scope) and (not p_exact or co.canonical_key=p_root) order by (co.canonical_key=p_root) desc nulls last,co.canonical_key,p.id limit 100),
 eligible as materialized(select * from bounded b where knowledge.pin_current((select p from knowledge.reviewed_pins p where p.id=b.id)) order by (canonical_key=p_root) desc nulls last,canonical_key,id limit p_limit)
 select coalesce(jsonb_agg(jsonb_build_object('pin',to_jsonb(e),'candidate',ac.payload,'evidenceJson',knowledge.persisted_evidence_json(e.version_id)) order by e.canonical_key),'[]'::jsonb) into pins from eligible e join knowledge.revision_lineage l on l.version_id=e.version_id join knowledge.acquisition_candidates ac on ac.id=l.candidate_id;
 select coalesce(jsonb_agg(to_jsonb(e) order by e.id),'[]'::jsonb) into edges from (select e.* from knowledge.reviewed_edges e where e.app=p_app and e.generation=p_generation and e.from_pin in(select (x->'pin'->>'id')::uuid from jsonb_array_elements(pins) x) and e.to_pin in(select (x->'pin'->>'id')::uuid from jsonb_array_elements(pins) x) and knowledge.edge_current(e) order by e.id limit 100) e;
 select coalesce(jsonb_agg(jsonb_build_object('key',domain_key,'parent',parent_key) order by domain_key),'[]'::jsonb) into ds from knowledge.domain_links;
 result:=jsonb_build_object('app',p_app,'generation',p_generation,'nowMs',knowledge.now_ms(),'pins',pins,'edges',edges,'domains',ds,'synthetic',true);
 if octet_length(result::text)>524288 then return null;end if;return result;
end $$;
revoke all on knowledge.domain_links,knowledge.graph_app_grants,knowledge.reviewed_pins,knowledge.reviewed_edges,knowledge.edge_withdrawals from public,anon,authenticated,service_role,ske_read,ske_queue,ske_rights,ske_ingest,ske_publish;
revoke all on all functions in schema knowledge from public,anon,authenticated,service_role,ske_read;
grant execute on function knowledge.now_ms() to ske_graph_admin,ske_graph;
grant execute on function knowledge.guard_domain_link(),knowledge.guard_graph_grant() to ske_graph_admin;
grant execute on function knowledge.guard_edge_withdrawal() to ske_revoke;
grant execute on function knowledge.graph_app_allowed(text,int),knowledge.pin_digest(text,int,uuid,uuid,text,text,text,bigint,name),knowledge.pin_current(knowledge.reviewed_pins),knowledge.edge_digest(text,int,uuid,uuid,text,text,bigint,name,text,text),knowledge.edge_current(knowledge.reviewed_edges) to ske_graph,ske_review;
grant execute on function knowledge.guard_reviewed_pin(),knowledge.guard_reviewed_edge(),knowledge.pin_revision(text,int,uuid,bigint),knowledge.review_edge(text,int,uuid,uuid,text,text,bigint) to ske_review;
grant execute on function knowledge.graph_bundle(text,int,text,boolean,int,text,boolean),knowledge.current_revision(uuid),knowledge.durable_status(uuid),knowledge.content_digest(uuid),knowledge.legacy_content_digest(uuid),knowledge.canonical_candidate_json(text,text,text,text,text,text,jsonb,text),knowledge.persisted_evidence_body(uuid),knowledge.persisted_evidence_json(uuid),knowledge.persisted_evidence_hash(uuid),knowledge.evidence_body(uuid,text,int,text,text,uuid,text,text,text,text,text,bigint,bigint),knowledge.durable_review_digest(uuid,text,text,name,text,text,timestamptz,uuid),knowledge.review_manifest_digest(uuid),knowledge.rights_eligible(uuid,timestamptz) to ske_graph;
reset role;
commit;
