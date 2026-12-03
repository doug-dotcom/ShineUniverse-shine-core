-- GO 07 offline candidate; apply only to disposable PostgreSQL.
begin;
set local role ske_owner;
set local search_path=pg_catalog,knowledge;
create table knowledge.gateway_nonces(
 app text not null,generation int not null,nonce text not null check(nonce ~ '^[0-9a-f]{64}$'),
 principal name not null default session_user check(principal=session_user),
 request_hash text not null check(request_hash ~ '^[0-9a-f]{64}$'),
 expires_ms bigint not null, consumed_ms bigint not null default knowledge.now_ms(),
 primary key(app,generation,nonce),
 foreign key(app,generation) references knowledge.graph_app_grants,
 check(expires_ms>consumed_ms and expires_ms<=consumed_ms+60000)
);
alter table knowledge.gateway_nonces enable row level security;
alter table knowledge.gateway_nonces force row level security;
create policy gateway_nonce_read on knowledge.gateway_nonces for select to ske_graph using(principal=session_user and knowledge.revocation_scope(app,generation));
create policy gateway_nonce_insert on knowledge.gateway_nonces for insert to ske_graph with check(principal=session_user and knowledge.graph_app_allowed(app,generation));
grant select,insert on knowledge.gateway_nonces to ske_graph;
create function knowledge.consume_gateway_nonce(p_app text,p_generation int,p_nonce text,p_hash text,p_expires bigint) returns boolean
language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare n int;t bigint;
begin
 if current_user<>'ske_graph' or p_nonce is null or p_nonce !~ '^[0-9a-f]{64}$' or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' or p_expires is null then return false;end if;
 perform pg_advisory_xact_lock(74004::bigint);
 t:=knowledge.now_ms();
 if not knowledge.graph_app_allowed(p_app,p_generation) or p_expires<=t or p_expires>t+60000 then return false;end if;
 if (select count(*) from knowledge.gateway_nonces where app=p_app and generation=p_generation)>=10000 then return false;end if;
 insert into knowledge.gateway_nonces(app,generation,nonce,request_hash,expires_ms,consumed_ms) values(p_app,p_generation,p_nonce,p_hash,p_expires,t) on conflict do nothing;
 get diagnostics n=row_count;return n=1;
end $$;
revoke all on knowledge.gateway_nonces from public,anon,authenticated,service_role,ske_read,ske_queue,ske_ingest,ske_review,ske_publish,ske_rights,ske_revoke,ske_graph_admin;
revoke all on function knowledge.consume_gateway_nonce(text,int,text,text,bigint) from public,anon,authenticated,service_role,ske_read;
grant execute on function knowledge.consume_gateway_nonce(text,int,text,text,bigint) to ske_graph;
reset role;
commit;
