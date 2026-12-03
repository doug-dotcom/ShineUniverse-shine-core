-- SKE-TGS-002 GO 03: disposable PostgreSQL candidate; no hosted installation.
begin;
set local role ske_owner;
set local search_path=pg_catalog,knowledge;
-- Separate durable queue; legacy jobs remains a held compatibility contract.
create table knowledge.acquisition_jobs(
 id uuid primary key default gen_random_uuid(),
 principal name not null default session_user check(principal=session_user),
 idempotency_key text not null check(idempotency_key ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
 canonical_key text not null check(canonical_key ~ '^[a-z0-9-]{1,80}:[a-z0-9-]{1,80}:en-AU:global:general$'),
 source_id uuid not null references knowledge.sources,
 rights_id uuid not null,
 payload_hash text not null check(payload_hash ~ '^[0-9a-f]{64}$'),
 state text not null default 'queued' check(state in ('queued','leased','retry','staged','duplicate','quarantined')),
 attempts int not null default 0 check(attempts between 0 and 3),
 lease_token uuid, lease_until timestamptz, worker_session name,
 candidate_id uuid, reason text,
 paid_cost numeric not null default 0 check(paid_cost=0),
 created_at timestamptz not null default clock_timestamp(),
 unique(principal,idempotency_key), foreign key(source_id,rights_id) references knowledge.source_rights(source_id,id),
 check((state='leased' and lease_token is not null and lease_until is not null and worker_session is not null) or (state<>'leased' and lease_token is null and lease_until is null and worker_session is null)),
 check((state in ('staged','duplicate'))=(candidate_id is not null)),
 check(state not in ('queued','retry') or attempts<3)
);
create table knowledge.acquisition_candidates(
 id uuid primary key default gen_random_uuid(),
 canonical_key text not null unique,
 source_id uuid not null references knowledge.sources,
 rights_id uuid not null,
 payload jsonb not null,
 content_hash text not null check(content_hash ~ '^[0-9a-f]{64}$'),
 fingerprint text not null unique check(fingerprint ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default clock_timestamp(),
 foreign key(source_id,rights_id) references knowledge.source_rights(source_id,id),
 check(octet_length(payload::text)<=64000),
 check(payload->'synthetic'='true'::jsonb and payload->'verified'='false'::jsonb and payload->'publishable'='false'::jsonb and payload->>'state'='proposed')
);
alter table knowledge.acquisition_jobs add foreign key(candidate_id) references knowledge.acquisition_candidates;
create index ske_acq_queue_idx on knowledge.acquisition_jobs(state,created_at,id);
create index ske_acq_lease_idx on knowledge.acquisition_jobs(lease_until) where state='leased';
alter table knowledge.acquisition_jobs enable row level security;
alter table knowledge.acquisition_jobs force row level security;
alter table knowledge.acquisition_candidates enable row level security;
alter table knowledge.acquisition_candidates force row level security;
-- Invoker functions run under a dedicated future queue role. NOLOGIN and no runtime members.
reset role;
create role ske_queue nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
grant usage on schema knowledge to ske_queue;
set local role ske_owner;
create policy queue_read on knowledge.acquisition_jobs for select to ske_queue using(principal=session_user);
create policy queue_insert on knowledge.acquisition_jobs for insert to ske_queue with check(principal=session_user);
create policy queue_update on knowledge.acquisition_jobs for update to ske_queue using(principal=session_user) with check(principal=session_user);
create policy candidate_read on knowledge.acquisition_candidates for select to ske_queue using(true);
create policy candidate_insert on knowledge.acquisition_candidates for insert to ske_queue with check(true);
grant select,insert on knowledge.acquisition_jobs to ske_queue;
grant update(state,attempts,lease_token,lease_until,worker_session,candidate_id,reason) on knowledge.acquisition_jobs to ske_queue;
grant select,insert on knowledge.acquisition_candidates to ske_queue;
-- Existing rights gates need only these read grants, not ingestion/reviewer/publisher authority.
create policy queue_sources on knowledge.sources for select to ske_queue using(true);
create policy queue_rights on knowledge.source_rights for select to ske_queue using(true);
create policy queue_assessments on knowledge.source_assessments for select to ske_queue using(true);
create policy queue_withdrawals on knowledge.source_rights_withdrawals for select to ske_queue using(true);
grant select on knowledge.sources,knowledge.source_rights,knowledge.source_assessments,knowledge.source_rights_withdrawals to ske_queue;
grant execute on function knowledge.rights_eligible(uuid,timestamptz),knowledge.canonical_candidate_json(text,text,text,text,text,text,jsonb,text) to ske_queue;
create function knowledge.queue_hash(p_key text,p_source uuid,p_rights uuid) returns text language sql immutable security invoker set search_path=pg_catalog,knowledge as $$
 select encode(sha256(convert_to(jsonb_build_array('ske-queue-v1',p_key,p_source::text,p_rights::text,0)::text,'UTF8')),'hex')
$$;
create function knowledge.queue_admitted(p_source uuid,p_rights uuid) returns boolean language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select exists(select 1 from knowledge.sources s join knowledge.source_rights r on r.source_id=s.id where s.id=p_source and r.id=p_rights and s.uri ~ '^https://example[.]invalid/[a-z0-9/-]{1,160}$' and knowledge.rights_eligible(r.id,clock_timestamp()))
$$;
-- State transition trigger protects even direct table writes by the held queue role.
create function knowledge.guard_queue() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_queue' or new.principal<>session_user or new.paid_cost<>0 then raise exception 'queue role/budget' using errcode='23514'; end if;
 if tg_op='INSERT' then
  if new.attempts<>0 or new.state not in ('queued','quarantined') or new.payload_hash<>knowledge.queue_hash(new.canonical_key,new.source_id,new.rights_id) or (new.state='queued' and not knowledge.queue_admitted(new.source_id,new.rights_id)) then raise exception 'invalid queue admission' using errcode='23514'; end if;
 else
  if old.state in ('staged','duplicate','quarantined') then raise exception 'terminal job immutable' using errcode='23514'; end if;
  if new.state='leased' then
   if old.state not in ('queued','retry') or new.attempts<>old.attempts+1 or new.lease_until<=clock_timestamp() or new.lease_until>clock_timestamp()+interval '60 seconds' or new.worker_session<>session_user or not knowledge.queue_admitted(new.source_id,new.rights_id) then raise exception 'invalid lease' using errcode='23514'; end if;
  elsif new.attempts<>old.attempts or new.state not in ('retry','staged','duplicate','quarantined') or (old.state<>'leased' and new.state<>'quarantined') then raise exception 'invalid transition' using errcode='23514';
  elsif new.state in ('staged','duplicate') and (old.lease_until<=clock_timestamp() or not knowledge.queue_admitted(new.source_id,new.rights_id) or not exists(select 1 from knowledge.acquisition_candidates c where c.id=new.candidate_id and c.source_id=new.source_id and c.rights_id=new.rights_id and (new.state='duplicate' or c.canonical_key=new.canonical_key))) then raise exception 'invalid completion' using errcode='23514';
  end if;
 end if;
 return new;
end $$;
create trigger acquisition_job_guard before insert or update on knowledge.acquisition_jobs for each row execute function knowledge.guard_queue();
create function knowledge.guard_candidate_insert() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare expected text;
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_queue' or not knowledge.queue_admitted(new.source_id,new.rights_id)
 or not exists(select 1 from knowledge.acquisition_jobs j where j.canonical_key=new.canonical_key and j.source_id=new.source_id and j.rights_id=new.rights_id and j.state='leased' and j.lease_until>clock_timestamp() and j.worker_session=session_user)
 or new.payload->>'canonicalKey' is distinct from new.canonical_key
 or new.payload->>'domain' is distinct from split_part(new.canonical_key,':',1)
 or new.payload->>'locale' is distinct from 'en-AU' or new.payload->>'jurisdiction' is distinct from 'global' or new.payload->>'context' is distinct from 'general'
 or new.payload->'synthetic' is distinct from 'true'::jsonb or new.payload->'verified' is distinct from 'false'::jsonb or new.payload->'publishable' is distinct from 'false'::jsonb or new.payload->>'state' is distinct from 'proposed'
 then raise exception 'candidate admission' using errcode='23514'; end if;
 expected:=encode(sha256(convert_to(knowledge.canonical_candidate_json(new.canonical_key,new.payload->>'domain','en-AU','global','general',new.payload->>'summary',new.payload->'claims',new.payload->>'attribution'),'UTF8')),'hex');
 if new.content_hash is distinct from expected then raise exception 'candidate content integrity' using errcode='23514'; end if;
 return new;
end $$;
create trigger acquisition_candidate_guard before insert on knowledge.acquisition_candidates for each row execute function knowledge.guard_candidate_insert();
create function knowledge.submit_acquisition(p_idempotency text,p_key text,p_source uuid,p_rights uuid,p_budget numeric default 0) returns knowledge.acquisition_jobs language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare j knowledge.acquisition_jobs; h text;
begin
 if p_budget is distinct from 0 then raise exception 'zero budget required' using errcode='23514'; end if;
 h:=knowledge.queue_hash(p_key,p_source,p_rights);
 perform pg_advisory_xact_lock(74005);
 select * into j from knowledge.acquisition_jobs where principal=session_user and idempotency_key=p_idempotency;
 if found then if j.payload_hash<>h then raise exception 'idempotency conflict' using errcode='23514'; end if; return j; end if;
 if (select count(*) from knowledge.acquisition_jobs)>=1000 then raise exception 'queue capacity' using errcode='23514'; end if;
 insert into knowledge.acquisition_jobs(idempotency_key,canonical_key,source_id,rights_id,payload_hash,state,reason)
 values(p_idempotency,p_key,p_source,p_rights,h,case when knowledge.queue_admitted(p_source,p_rights) then 'queued' else 'quarantined' end,case when not knowledge.queue_admitted(p_source,p_rights) then 'source-not-admitted' end) returning * into j;
 return j;
end $$;
create function knowledge.recover_acquisition(p_limit int default 20) returns int language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare n int;
begin
 if p_limit is null or p_limit<1 or p_limit>20 then raise exception 'recovery bound' using errcode='23514'; end if;
 with expired as (select id from knowledge.acquisition_jobs where state='leased' and lease_until<=clock_timestamp() order by lease_until,id limit p_limit for update skip locked)
 update knowledge.acquisition_jobs j set state=case when attempts>=3 or not knowledge.queue_admitted(source_id,rights_id) then 'quarantined' else 'retry' end,reason='lease-expired',lease_token=null,lease_until=null,worker_session=null from expired e where j.id=e.id;
 get diagnostics n=row_count;return n;
end $$;
create function knowledge.claim_acquisition(p_limit int default 1,p_seconds int default 30) returns setof knowledge.acquisition_jobs language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 if p_limit is null or p_limit<1 or p_limit>20 or p_seconds is null or p_seconds<1 or p_seconds>60 then raise exception 'claim bound' using errcode='23514'; end if;
 perform knowledge.recover_acquisition(20);
 -- Quarantine newly ineligible queued work, bounded per claim.
 with denied as (select id from knowledge.acquisition_jobs where state in ('queued','retry') and not knowledge.queue_admitted(source_id,rights_id) limit 20 for update skip locked)
 update knowledge.acquisition_jobs j set state='quarantined',reason='source-not-admitted' from denied d where j.id=d.id;
 return query with ready as (select id from knowledge.acquisition_jobs where state in ('queued','retry') and attempts<3 and knowledge.queue_admitted(source_id,rights_id) order by created_at,id limit p_limit for update skip locked)
 update knowledge.acquisition_jobs j set state='leased',attempts=attempts+1,lease_token=gen_random_uuid(),lease_until=clock_timestamp()+make_interval(secs=>p_seconds),worker_session=session_user,reason=null from ready r where j.id=r.id returning j.*;
end $$;
create function knowledge.fail_acquisition(p_id uuid,p_token uuid,p_retry boolean) returns knowledge.acquisition_jobs language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare j knowledge.acquisition_jobs;
begin
 select * into j from knowledge.acquisition_jobs where id=p_id for update;
 if not found or j.state<>'leased' or j.lease_token is distinct from p_token or j.worker_session<>session_user or j.lease_until<=clock_timestamp() then raise exception 'stale lease' using errcode='23514'; end if;
 update knowledge.acquisition_jobs set state=case when p_retry and attempts<3 and knowledge.queue_admitted(source_id,rights_id) then 'retry' else 'quarantined' end,reason='worker-failure',lease_token=null,lease_until=null,worker_session=null where id=p_id returning * into j;
 return j;
end $$;
-- Candidate payload validation: no publication or actual acquisition; fixed synthetic provenance.
create function knowledge.complete_acquisition(p_id uuid,p_token uuid,p jsonb) returns knowledge.acquisition_jobs language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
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
revoke all on knowledge.acquisition_jobs,knowledge.acquisition_candidates from public,anon,authenticated,service_role,ske_read,ske_ingest,ske_review,ske_publish,ske_revoke,ske_rights;
revoke all on function knowledge.queue_hash(text,uuid,uuid),knowledge.queue_admitted(uuid,uuid),knowledge.guard_queue(),knowledge.guard_candidate_insert(),knowledge.submit_acquisition(text,text,uuid,uuid,numeric),knowledge.recover_acquisition(int),knowledge.claim_acquisition(int,int),knowledge.fail_acquisition(uuid,uuid,boolean),knowledge.complete_acquisition(uuid,uuid,jsonb) from public,anon,authenticated,service_role,ske_read,ske_ingest,ske_review,ske_publish,ske_revoke,ske_rights;
grant execute on function knowledge.queue_hash(text,uuid,uuid),knowledge.queue_admitted(uuid,uuid),knowledge.guard_queue(),knowledge.guard_candidate_insert(),knowledge.submit_acquisition(text,text,uuid,uuid,numeric),knowledge.recover_acquisition(int),knowledge.claim_acquisition(int,int),knowledge.fail_acquisition(uuid,uuid,boolean),knowledge.complete_acquisition(uuid,uuid,jsonb) to ske_queue;
reset role;
commit;
