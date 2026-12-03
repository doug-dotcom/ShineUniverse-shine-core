-- TGS003 GO03 disposable executor boundary; no runtime LOGIN roles or SECURITY DEFINER.
begin;
set local role ske_owner;
set local search_path=pg_catalog,knowledge;
create table knowledge.executor_grants(
 id uuid primary key default gen_random_uuid(),
 principal name not null,executor_role name not null check(executor_role in ('ske_queue','ske_ingest','ske_review','ske_graph_admin','ske_revoke','ske_graph','ske_doom_store')),
 shine_id uuid not null,session_id uuid not null,credential_id uuid not null,app_id text not null,
 generation int not null check(generation>0),operation text not null check(operation ~ '^[a-z][a-z0-9.-]{1,79}$'),
 valid_until_ms bigint not null,issuer name not null default session_user check(issuer=session_user),
 unique(principal,executor_role,operation,generation),check(issuer<>principal)
);
create table knowledge.executor_grant_revocations(grant_id uuid primary key references knowledge.executor_grants,reason text not null check(length(btrim(reason)) between 1 and 1000),revoked_at timestamptz not null default clock_timestamp());
create table knowledge.executor_admissions(
 request_id uuid primary key,grant_id uuid not null references knowledge.executor_grants,
 principal name not null default session_user check(principal=session_user),executor_role name not null default current_user check(executor_role=current_user),
 operation text not null,argument_hash text not null check(argument_hash ~ '^[0-9a-f]{64}$'),
 foundation_trace uuid not null,admitted_ms bigint not null default knowledge.now_ms(),
 unique(foundation_trace)
);
create table knowledge.executor_outcomes(
 request_id uuid primary key references knowledge.executor_admissions,
 principal name not null default session_user check(principal=session_user),executor_role name not null default current_user check(executor_role=current_user),
 outcome text not null check(outcome in ('completed','failed','withheld')),result_hash text check(result_hash ~ '^[0-9a-f]{64}$'),recorded_ms bigint not null default knowledge.now_ms(),
 check((outcome='completed')=(result_hash is not null))
);
do $$ declare t text;begin
 foreach t in array array['executor_grants','executor_grant_revocations','executor_admissions','executor_outcomes'] loop
 execute format('alter table knowledge.%I enable row level security',t);execute format('alter table knowledge.%I force row level security',t);
 end loop;
end $$;
create policy executor_admin_read on knowledge.executor_grants for select to ske_graph_admin,ske_revoke using(true);
create policy executor_admin_issue on knowledge.executor_grants for insert to ske_graph_admin with check(issuer=session_user);
grant select,insert on knowledge.executor_grants to ske_graph_admin;
grant select on knowledge.executor_grants to ske_revoke;
create policy executor_scoped_read on knowledge.executor_grants for select to ske_queue,ske_ingest,ske_review,ske_graph,ske_doom_store using(principal=session_user and executor_role=current_user);
grant select on knowledge.executor_grants to ske_queue,ske_ingest,ske_review,ske_graph,ske_doom_store;
create policy executor_revocation_read on knowledge.executor_grant_revocations for select to ske_queue,ske_ingest,ske_review,ske_graph_admin,ske_revoke,ske_graph,ske_doom_store using(exists(select 1 from knowledge.executor_grants g where g.id=grant_id));
create policy executor_revoke on knowledge.executor_grant_revocations for insert to ske_revoke with check(true);
grant select on knowledge.executor_grant_revocations to ske_queue,ske_ingest,ske_review,ske_graph_admin,ske_revoke,ske_graph,ske_doom_store;
grant insert on knowledge.executor_grant_revocations to ske_revoke;
create policy executor_admission_read on knowledge.executor_admissions for select to ske_queue,ske_ingest,ske_review,ske_graph_admin,ske_revoke,ske_graph,ske_doom_store using(principal=session_user and executor_role=current_user);
create policy executor_admission_insert on knowledge.executor_admissions for insert to ske_queue,ske_ingest,ske_review,ske_graph_admin,ske_revoke,ske_graph,ske_doom_store with check(principal=session_user and executor_role=current_user);
create policy executor_outcome_read on knowledge.executor_outcomes for select to ske_queue,ske_ingest,ske_review,ske_graph_admin,ske_revoke,ske_graph,ske_doom_store using(principal=session_user and executor_role=current_user);
create policy executor_outcome_insert on knowledge.executor_outcomes for insert to ske_queue,ske_ingest,ske_review,ske_graph_admin,ske_revoke,ske_graph,ske_doom_store with check(principal=session_user and executor_role=current_user);
grant select,insert on knowledge.executor_admissions,knowledge.executor_outcomes to ske_queue,ske_ingest,ske_review,ske_graph_admin,ske_revoke,ske_graph,ske_doom_store;
create function knowledge.guard_executor_grant() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_graph_admin' or new.issuer<>session_user or new.principal=session_user or new.valid_until_ms<=knowledge.now_ms() or new.valid_until_ms>knowledge.now_ms()+86400000 or new.generation<>coalesce((select max(generation)+1 from knowledge.executor_grants where principal=new.principal and executor_role=new.executor_role and operation=new.operation),1) then raise exception 'executor grant denied' using errcode='23514';end if;return new;
end $$;
create trigger executor_grant_guard before insert on knowledge.executor_grants for each row execute function knowledge.guard_executor_grant();
create function knowledge.guard_executor_revocation() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin perform pg_advisory_xact_lock(74004::bigint);new.revoked_at:=clock_timestamp();return new;end $$;
create trigger executor_revocation_guard before insert on knowledge.executor_grant_revocations for each row execute function knowledge.guard_executor_revocation();
create function knowledge.executor_grant_current(g uuid) returns boolean language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select exists(select 1 from knowledge.executor_grants x where x.id=g and x.principal=session_user and x.executor_role=current_user and x.valid_until_ms>knowledge.now_ms() and not exists(select 1 from knowledge.executor_grant_revocations r where r.grant_id=x.id) and not exists(select 1 from knowledge.executor_grants n where n.principal=x.principal and n.executor_role=x.executor_role and n.operation=x.operation and n.generation>x.generation))
$$;
create function knowledge.guard_executor_admission() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if not knowledge.executor_grant_current(new.grant_id) or not exists(select 1 from knowledge.executor_grants g where g.id=new.grant_id and g.operation=new.operation) then raise exception 'executor admission denied' using errcode='23514';end if;
 new.admitted_ms:=knowledge.now_ms();return new;
end $$;
create trigger executor_admission_guard before insert on knowledge.executor_admissions for each row execute function knowledge.guard_executor_admission();
create function knowledge.guard_executor_outcome() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 if not exists(select 1 from knowledge.executor_admissions a where a.request_id=new.request_id and a.principal=session_user and a.executor_role=current_user and (new.outcome<>'completed' or knowledge.executor_grant_current(a.grant_id))) then raise exception 'executor outcome denied' using errcode='23514';end if;
 new.recorded_ms:=knowledge.now_ms();return new;
end $$;
create trigger executor_outcome_guard before insert on knowledge.executor_outcomes for each row execute function knowledge.guard_executor_outcome();
create function knowledge.admit_executor(g uuid,r uuid,op text,h text,trace uuid,shine uuid,sess uuid,cred uuid,app text,gen int) returns boolean language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare n int;
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if not knowledge.executor_grant_current(g) or not exists(select 1 from knowledge.executor_grants x where x.id=g and x.operation=op and x.shine_id=shine and x.session_id=sess and x.credential_id=cred and x.app_id=app and x.generation=gen) then return false;end if;
 insert into knowledge.executor_admissions(request_id,grant_id,operation,argument_hash,foundation_trace) values(r,g,op,h,trace) on conflict do nothing;
 get diagnostics n=row_count;return n=1;
end $$;
create function knowledge.finish_executor(r uuid,s text,h text) returns boolean language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare n int;begin
 insert into knowledge.executor_outcomes(request_id,outcome,result_hash) values(r,s,h) on conflict do nothing;get diagnostics n=row_count;return n=1;
end $$;
-- Fixed parameterised administrative calls; no generic SQL or role argument.
create function knowledge.issue_reviewer_key(k text,who name,g int,fp text,f bigint,u bigint) returns text language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin insert into knowledge.reviewer_keys(key_id,reviewer,generation,fingerprint,valid_from_ms,valid_until_ms) values(k,who,g,fp,f,u);return k;end $$;
create function knowledge.withdraw_reviewer_key(k text,r text) returns boolean language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin insert into knowledge.reviewer_key_revocations(key_id,reason) values(k,r);return true;end $$;
revoke all on knowledge.executor_grants,knowledge.executor_grant_revocations,knowledge.executor_admissions,knowledge.executor_outcomes from public,anon,authenticated,service_role,ske_read,ske_publish,ske_rights;
revoke all on all functions in schema knowledge from public,anon,authenticated,service_role,ske_read;
-- Clock helper is required by all admitted executor roles; no data privileges added.
grant execute on function knowledge.now_ms() to ske_queue,ske_ingest,ske_review,ske_graph_admin,ske_revoke,ske_graph,ske_doom_store;
grant execute on function knowledge.guard_executor_grant() to ske_graph_admin;
grant execute on function knowledge.guard_executor_revocation() to ske_revoke;
grant execute on function knowledge.executor_grant_current(uuid),knowledge.guard_executor_admission(),knowledge.guard_executor_outcome(),knowledge.admit_executor(uuid,uuid,text,text,uuid,uuid,uuid,uuid,text,int),knowledge.finish_executor(uuid,text,text) to ske_queue,ske_ingest,ske_review,ske_graph_admin,ske_revoke,ske_graph,ske_doom_store;
grant execute on function knowledge.issue_reviewer_key(text,name,int,text,bigint,bigint) to ske_graph_admin;
grant execute on function knowledge.withdraw_reviewer_key(text,text) to ske_revoke;
reset role;
commit;
