-- GO05 offline replay tombstones and independently anchored consumer recovery.
begin;
set local role ske_owner;
set local search_path=pg_catalog,knowledge;
create table knowledge.gateway_nonce_archive (like knowledge.gateway_nonces including all);
alter table knowledge.gateway_nonce_archive add foreign key(app,generation) references knowledge.graph_app_grants;
alter table knowledge.gateway_nonce_archive enable row level security;
alter table knowledge.gateway_nonce_archive force row level security;
create policy nonce_archive_read on knowledge.gateway_nonce_archive for select to ske_graph using(principal=session_user and knowledge.revocation_scope(app,generation));
create policy nonce_archive_insert on knowledge.gateway_nonce_archive for insert to ske_graph with check(principal=session_user and knowledge.revocation_scope(app,generation));
grant select,insert on knowledge.gateway_nonce_archive to ske_graph;
create index ske_nonce_expiry_idx on knowledge.gateway_nonces(app,generation,expires_ms);
create policy expired_nonce_delete on knowledge.gateway_nonces for delete to ske_graph using(principal=session_user and knowledge.revocation_scope(app,generation));
grant delete on knowledge.gateway_nonces to ske_graph;
create function knowledge.guard_nonce_archive() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if new.expires_ms>knowledge.now_ms() or not exists(select 1 from knowledge.gateway_nonces n where n.app=new.app and n.generation=new.generation and n.nonce=new.nonce and n.principal=new.principal and n.request_hash=new.request_hash and n.expires_ms=new.expires_ms and n.consumed_ms=new.consumed_ms) then raise exception 'nonce archive denied' using errcode='23514';end if;return new;
end $$;
create trigger nonce_archive_gate before insert on knowledge.gateway_nonce_archive for each row execute function knowledge.guard_nonce_archive();
create function knowledge.guard_nonce_delete() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if not exists(select 1 from knowledge.gateway_nonce_archive a where a.app=old.app and a.generation=old.generation and a.nonce=old.nonce and a.principal=old.principal and a.request_hash=old.request_hash and a.expires_ms=old.expires_ms and a.consumed_ms=old.consumed_ms) then raise exception 'nonce tombstone required' using errcode='23514';end if;return old;
end $$;
create trigger nonce_delete_gate before delete on knowledge.gateway_nonces for each row execute function knowledge.guard_nonce_delete();
create function knowledge.archive_nonces(p_app text,p_generation int,p_limit int) returns int language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare x knowledge.gateway_nonces;n int:=0;
begin
 if current_user<>'ske_graph' or not knowledge.revocation_scope(p_app,p_generation) or p_limit is null or p_limit not between 1 and 100 then return null;end if;
 perform pg_advisory_xact_lock(74004::bigint);
 for x in select * from knowledge.gateway_nonces where app=p_app and generation=p_generation and expires_ms<=knowledge.now_ms() order by expires_ms,nonce limit p_limit loop
 insert into knowledge.gateway_nonce_archive values(x.app,x.generation,x.nonce,x.principal,x.request_hash,x.expires_ms,x.consumed_ms) on conflict do nothing;
 delete from knowledge.gateway_nonces where app=x.app and generation=x.generation and nonce=x.nonce;n:=n+1;end loop;return n;
end $$;
create or replace function knowledge.consume_gateway_nonce(p_app text,p_generation int,p_nonce text,p_hash text,p_expires bigint) returns boolean
language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare n int;t bigint;
begin
 if current_user<>'ske_graph' or p_nonce is null or p_nonce !~ '^[0-9a-f]{64}$' or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' or p_expires is null then return false;end if;
 perform pg_advisory_xact_lock(74004::bigint);
 t:=knowledge.now_ms();
 if not knowledge.graph_app_allowed(p_app,p_generation) or p_expires<=t or p_expires>t+60000 then return false;end if;
 if exists(select 1 from knowledge.gateway_nonce_archive where app=p_app and generation=p_generation and nonce=p_nonce) then return false;end if;
 if (select count(*) from knowledge.gateway_nonce_archive where app=p_app and generation=p_generation)>=100000 then return false;end if;
 if (select count(*) from knowledge.gateway_nonces where app=p_app and generation=p_generation)>=10000 then return false;end if;
 insert into knowledge.gateway_nonces(app,generation,nonce,request_hash,expires_ms,consumed_ms) values(p_app,p_generation,p_nonce,p_hash,p_expires,t) on conflict do nothing;
 get diagnostics n=row_count;return n=1;
end $$;
-- Archive consumer pages with their exact acknowledgement; preserve original logical history.
create table knowledge.doom_history_archive(
 id uuid primary key,generation int not null,principal name not null default session_user check(principal=session_user),
 ordinal int not null,after_seq bigint not null,through_seq bigint not null,envelope jsonb not null,nonce text not null,
 ack_envelope jsonb not null,unique(generation,principal,ordinal),unique(generation,principal,nonce)
);
alter table knowledge.doom_history_archive enable row level security;
alter table knowledge.doom_history_archive force row level security;
create policy doom_archive_read on knowledge.doom_history_archive for select to ske_doom_store using(principal=session_user and knowledge.doom_store_scope(generation));
create policy doom_archive_insert on knowledge.doom_history_archive for insert to ske_doom_store with check(principal=session_user and knowledge.doom_store_scope(generation));
grant select,insert on knowledge.doom_history_archive to ske_doom_store;
create policy doom_pages_delete on knowledge.doom_sync_pages for delete to ske_doom_store using(principal=session_user and knowledge.doom_store_scope(generation));
create policy doom_acks_delete on knowledge.doom_sync_acks for delete to ske_doom_store using(principal=session_user and knowledge.doom_store_scope(generation));
grant delete on knowledge.doom_sync_pages,knowledge.doom_sync_acks to ske_doom_store;
create function knowledge.guard_doom_archive() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74006::bigint);
 if not exists(select 1 from knowledge.doom_sync_pages p join knowledge.doom_sync_acks a on a.page_id=p.id and a.generation=p.generation and a.principal=p.principal where p.id=new.id and p.generation=new.generation and p.principal=new.principal and p.ordinal=new.ordinal and p.after_seq=new.after_seq and p.through_seq=new.through_seq and p.envelope=new.envelope and p.nonce=new.nonce and a.envelope=new.ack_envelope) then raise exception 'exact acknowledged page required' using errcode='23514';end if;return new;
end $$;
create trigger doom_archive_gate before insert on knowledge.doom_history_archive for each row execute function knowledge.guard_doom_archive();
create function knowledge.guard_doom_history_delete() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74006::bigint);
 if tg_table_name='doom_sync_pages' then
 if not exists(select 1 from knowledge.doom_history_archive a where a.id=old.id and a.generation=old.generation and a.principal=old.principal and a.envelope=old.envelope and a.ordinal=old.ordinal and a.nonce=old.nonce and a.after_seq=old.after_seq and a.through_seq=old.through_seq) then raise exception 'page archive required' using errcode='23514';end if;
 else
 if not exists(select 1 from knowledge.doom_history_archive a where a.id=old.page_id and a.generation=old.generation and a.principal=old.principal and a.ack_envelope=old.envelope) then raise exception 'ack archive required' using errcode='23514';end if;
 end if;return old;
end $$;
create trigger doom_page_delete_gate before delete on knowledge.doom_sync_pages for each row execute function knowledge.guard_doom_history_delete();
create trigger doom_ack_delete_gate before delete on knowledge.doom_sync_acks for each row execute function knowledge.guard_doom_history_delete();
create function knowledge.compact_doom_history(g int,lim int) returns int language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare p knowledge.doom_sync_pages;a jsonb;n int:=0;
begin
 if not knowledge.doom_store_scope(g) or lim is null or lim not between 1 and 100 then return null;end if;
 perform pg_advisory_xact_lock(74006::bigint);
 for p in select x.* from knowledge.doom_sync_pages x where x.generation=g and exists(select 1 from knowledge.doom_sync_acks a where a.page_id=x.id and a.generation=g) order by x.ordinal limit lim loop
 select envelope into a from knowledge.doom_sync_acks where page_id=p.id and generation=g;
 insert into knowledge.doom_history_archive values(p.id,p.generation,p.principal,p.ordinal,p.after_seq,p.through_seq,p.envelope,p.nonce,a);
 delete from knowledge.doom_sync_acks where page_id=p.id and generation=g;
 delete from knowledge.doom_sync_pages where id=p.id and generation=g;n:=n+1;
 end loop;return n;
end $$;
-- Recovery anchor stored separately from consumer history and signed by independent authority in Node.
create table knowledge.doom_recovery_anchors(
 generation int not null,principal name not null default session_user check(principal=session_user),
 serial bigint not null check(serial>0),previous_hash text not null check(previous_hash ~ '^[0-9a-f]{64}$'),
 state_hash text not null check(state_hash ~ '^[0-9a-f]{64}$'),through_seq bigint not null check(through_seq>=0),
 envelope jsonb not null check(octet_length(envelope::text)<=48000),
 primary key(generation,principal,serial)
);
alter table knowledge.doom_recovery_anchors enable row level security;
alter table knowledge.doom_recovery_anchors force row level security;
create policy anchor_read on knowledge.doom_recovery_anchors for select to ske_graph using(principal=session_user and knowledge.revocation_scope('doom',generation));
create policy anchor_insert on knowledge.doom_recovery_anchors for insert to ske_graph with check(principal=session_user and knowledge.revocation_scope('doom',generation));
grant select,insert on knowledge.doom_recovery_anchors to ske_graph;
create function knowledge.recovery_anchor_load(p_app text,g int) returns jsonb language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select case when p_app='doom' and knowledge.revocation_scope('doom',g) then (select envelope from knowledge.doom_recovery_anchors where generation=g order by serial desc limit 1) end
$$;
create function knowledge.recovery_anchor_commit(p_app text,g int,e jsonb) returns boolean language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare prev knowledge.doom_recovery_anchors;b jsonb;
begin
 if current_setting('transaction_isolation')<>'read committed' or p_app<>'doom' or not knowledge.graph_app_allowed('doom',g) then return false;end if;
 perform pg_advisory_xact_lock(74004::bigint);
 b:=e->'body';select * into prev from knowledge.doom_recovery_anchors where generation=g order by serial desc limit 1;
 if e->>'signature' is null or b->>'stateHash' is null or b->>'contract' is distinct from 'ske-doom-recovery-v1' or b->>'app' is distinct from 'doom' or (b->>'generation')::int is distinct from g or b->>'principal' is distinct from session_user::text or (b->>'serial')::bigint is distinct from coalesce(prev.serial,0)+1 or b->>'previousHash' is distinct from coalesce(prev.state_hash,repeat('0',64)) or (b->>'through')::bigint<coalesce(prev.through_seq,0) or (b->>'through')::bigint>coalesce((select acknowledged from knowledge.revocation_streams where app='doom' and generation=g),0) or e->>'signature' !~ '^[0-9a-f]{128}$' then return false;end if;
 insert into knowledge.doom_recovery_anchors(generation,serial,previous_hash,state_hash,through_seq,envelope) values(g,(b->>'serial')::bigint,b->>'previousHash',b->>'stateHash',(b->>'through')::bigint,e);return true;
end $$;
revoke all on knowledge.gateway_nonce_archive,knowledge.doom_history_archive,knowledge.doom_recovery_anchors from public,anon,authenticated,service_role,ske_read;
revoke all on function knowledge.guard_nonce_archive(),knowledge.guard_nonce_delete(),knowledge.archive_nonces(text,int,int),knowledge.guard_doom_archive(),knowledge.guard_doom_history_delete(),knowledge.compact_doom_history(int,int),knowledge.recovery_anchor_load(text,int),knowledge.recovery_anchor_commit(text,int,jsonb) from public,anon,authenticated,service_role,ske_read;
grant execute on function knowledge.guard_nonce_archive(),knowledge.guard_nonce_delete(),knowledge.archive_nonces(text,int,int),knowledge.recovery_anchor_load(text,int),knowledge.recovery_anchor_commit(text,int,jsonb) to ske_graph;
grant execute on function knowledge.guard_doom_archive(),knowledge.guard_doom_history_delete(),knowledge.compact_doom_history(int,int) to ske_doom_store;
create or replace function knowledge.doom_commit_page(g int,p_ordinal int,p jsonb) returns uuid language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare prev bigint; n int; result uuid;
begin
 perform pg_advisory_xact_lock(74006::bigint);
 if not knowledge.doom_store_scope(g) or p->>'contract' is distinct from 'ske-revocation-v1' or p->>'kind' is distinct from 'page' or p->>'app' is distinct from 'doom' or (p->>'generation')::int is distinct from g or p->>'signature' !~ '^[0-9a-f]{128}$' then raise exception 'page scope' using errcode='23514';end if;
 select greatest(coalesce((select max(ordinal) from knowledge.doom_sync_pages where generation=g),0),coalesce((select max(ordinal) from knowledge.doom_history_archive where generation=g),0)) into n;
 select greatest(coalesce((select max(through_seq) from knowledge.doom_sync_pages where generation=g),0),coalesce((select max(through_seq) from knowledge.doom_history_archive where generation=g),0)) into prev;
 if exists(select 1 from knowledge.doom_history_archive where generation=g and nonce=p->>'nonce') or p_ordinal<>n+1 or (p->'payload'->>'after')::bigint is distinct from prev or (p->'payload'->>'through')::bigint is distinct from prev+jsonb_array_length(p->'payload'->'events') then raise exception 'page conflict' using errcode='23514';end if;
 insert into knowledge.doom_sync_pages(generation,ordinal,after_seq,through_seq,envelope,nonce) values(g,p_ordinal,prev,(p->'payload'->>'through')::bigint,p,p->>'nonce') returning id into result;return result;
end $$;
create or replace function knowledge.doom_stage_snapshot(g int,k text,r text,prev text,p text,h text) returns text language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare old knowledge.doom_snapshots; head text; b jsonb;
begin
 perform pg_advisory_xact_lock(74006::bigint);
 if not knowledge.doom_store_scope(g) or h is distinct from encode(sha256(convert_to(p,'UTF8')),'hex') then raise exception 'snapshot digest' using errcode='23514';end if;
 b:=p::jsonb;
 if b->>'canonicalKey' is distinct from k or b->>'revisionId' is distinct from r or b->>'previousRevision' is distinct from prev or b->'synthetic' is distinct from 'true'::jsonb or b->'publishable' is distinct from 'false'::jsonb or (b->>'generation')::int is distinct from g then raise exception 'snapshot scope' using errcode='23514';end if;
 select * into old from knowledge.doom_snapshots where generation=g and revision_id=r;
 if found then if old.snapshot_hash<>h then raise exception 'snapshot conflict' using errcode='23514';end if;return 'duplicate';end if;
 select s.revision_id into head from knowledge.doom_snapshots s where s.generation=g and s.canonical_key=k and not exists(select 1 from knowledge.doom_snapshots n where n.generation=g and n.previous_revision=s.revision_id);
 if head is distinct from prev then raise exception 'replacement conflict' using errcode='23514';end if;
 if prev is not null and not exists(select 1 from (select generation,envelope from knowledge.doom_sync_pages union all select generation,envelope from knowledge.doom_history_archive) d cross join lateral jsonb_array_elements(d.envelope->'payload'->'events') e where d.generation=g and e->>'kind'='revision' and e->>'externalId'=prev) then raise exception 'predecessor not revoked' using errcode='23514';end if;
 if (select count(*) from knowledge.doom_snapshots where generation=g)>=1000 then raise exception 'snapshot capacity' using errcode='23514';end if;
 insert into knowledge.doom_snapshots(generation,canonical_key,revision_id,previous_revision,snapshot_json,snapshot_hash) values(g,k,r,prev,p,h);return 'staged';
end $$;
create or replace function knowledge.doom_store_load(g int) returns jsonb language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select case when knowledge.doom_store_scope(g) then jsonb_build_object('pages',coalesce((select jsonb_agg(to_jsonb(p) order by ordinal) from (select id,generation,principal,ordinal,after_seq,through_seq,envelope,nonce from knowledge.doom_sync_pages where generation=g union all select id,generation,principal,ordinal,after_seq,through_seq,envelope,nonce from knowledge.doom_history_archive where generation=g)p),'[]'::jsonb),'acks',coalesce((select jsonb_agg(to_jsonb(a)) from (select generation,principal,page_id,envelope from knowledge.doom_sync_acks where generation=g union all select generation,principal,id as page_id,ack_envelope as envelope from knowledge.doom_history_archive where generation=g)a),'[]'::jsonb),'snapshots',coalesce((select jsonb_agg(to_jsonb(s)) from knowledge.doom_snapshots s where generation=g),'[]'::jsonb)) end
$$;
reset role;
commit;
