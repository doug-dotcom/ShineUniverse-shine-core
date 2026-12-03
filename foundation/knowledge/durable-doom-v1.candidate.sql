-- GO 08 disposable-only consumer store. Not Doom's live catalogue.
begin;
create role ske_doom_store nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
grant usage on schema knowledge to ske_doom_store;
set local role ske_owner;
set local search_path=pg_catalog,knowledge;
create policy doom_store_grants on knowledge.graph_app_grants for select to ske_doom_store using(app='doom' and principal=session_user);
grant select on knowledge.graph_app_grants to ske_doom_store;
create function knowledge.doom_store_scope(g int) returns boolean language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select exists(select 1 from knowledge.graph_app_grants where app='doom' and generation=g and principal=session_user)
$$;
create table knowledge.doom_sync_pages(
 id uuid primary key default gen_random_uuid(),generation int not null,principal name not null default session_user check(principal=session_user),
 ordinal int not null check(ordinal between 1 and 1000),after_seq bigint not null check(after_seq>=0),through_seq bigint not null check(through_seq>=after_seq),
 envelope jsonb not null,nonce text not null check(nonce ~ '^[0-9a-f]{64}$'),
 unique(generation,principal,ordinal),unique(generation,principal,nonce),
 check(octet_length(envelope::text)<=20000)
);
create table knowledge.doom_sync_acks(
 generation int not null,principal name not null default session_user check(principal=session_user),
 page_id uuid not null references knowledge.doom_sync_pages(id),envelope jsonb not null,
 primary key(generation,principal,page_id),check(octet_length(envelope::text)<=4000)
);
create table knowledge.doom_snapshots(
 id uuid primary key default gen_random_uuid(),generation int not null,principal name not null default session_user check(principal=session_user),
 canonical_key text not null check(canonical_key ~ '^[a-z0-9-]{1,80}:[a-z0-9-]{1,80}:en-AU:global:general$'),
 revision_id text not null check(revision_id ~ '^[0-9a-f]{64}$'),previous_revision text,
 snapshot_json text not null check(octet_length(snapshot_json)<=64000),snapshot_hash text not null check(snapshot_hash ~ '^[0-9a-f]{64}$'),
 unique(generation,principal,revision_id),unique(generation,principal,previous_revision),
 check(previous_revision is null or previous_revision ~ '^[0-9a-f]{64}$'),
 check(previous_revision is distinct from revision_id)
);
create unique index ske_doom_first_snapshot on knowledge.doom_snapshots(generation,principal,canonical_key) where previous_revision is null;
create index ske_doom_snapshot_key on knowledge.doom_snapshots(generation,principal,canonical_key);
do $$ declare t text;begin
 foreach t in array array['doom_sync_pages','doom_sync_acks','doom_snapshots'] loop
 execute format('alter table knowledge.%I enable row level security',t);
 execute format('alter table knowledge.%I force row level security',t);
 execute format('create policy scoped_doom_read on knowledge.%I for select to ske_doom_store using(principal=session_user and knowledge.doom_store_scope(generation))',t);
 execute format('create policy scoped_doom_insert on knowledge.%I for insert to ske_doom_store with check(principal=session_user and knowledge.doom_store_scope(generation))',t);
 execute format('grant select,insert on knowledge.%I to ske_doom_store',t);
 end loop;
end $$;
create function knowledge.doom_commit_page(g int,p_ordinal int,p jsonb) returns uuid language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare prev bigint; n int; result uuid;
begin
 perform pg_advisory_xact_lock(74006::bigint);
 if not knowledge.doom_store_scope(g) or p->>'contract' is distinct from 'ske-revocation-v1' or p->>'kind' is distinct from 'page' or p->>'app' is distinct from 'doom' or (p->>'generation')::int is distinct from g or p->>'signature' !~ '^[0-9a-f]{128}$' then raise exception 'page scope' using errcode='23514';end if;
 select coalesce(max(ordinal),0) into n from knowledge.doom_sync_pages where generation=g;
 select coalesce(max(through_seq),0) into prev from knowledge.doom_sync_pages where generation=g;
 if p_ordinal<>n+1 or (p->'payload'->>'after')::bigint is distinct from prev or (p->'payload'->>'through')::bigint is distinct from prev+jsonb_array_length(p->'payload'->'events') then raise exception 'page conflict' using errcode='23514';end if;
 insert into knowledge.doom_sync_pages(generation,ordinal,after_seq,through_seq,envelope,nonce) values(g,p_ordinal,prev,(p->'payload'->>'through')::bigint,p,p->>'nonce') returning id into result;return result;
end $$;
create function knowledge.doom_commit_ack(g int,p_page uuid,p jsonb) returns boolean language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74006::bigint);
 if not knowledge.doom_store_scope(g) or p->>'contract' is distinct from 'ske-revocation-v1' or p->>'kind' is distinct from 'ack' or p->>'app' is distinct from 'doom' or (p->>'generation')::int is distinct from g or not exists(select 1 from knowledge.doom_sync_pages d where d.id=p_page and d.generation=g and (p->'payload'->>'acknowledged')::bigint>=d.through_seq) then return false;end if;
 insert into knowledge.doom_sync_acks(generation,page_id,envelope) values(g,p_page,p) on conflict do nothing;return true;
end $$;
create function knowledge.doom_stage_snapshot(g int,k text,r text,prev text,p text,h text) returns text language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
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
 if prev is not null and not exists(select 1 from knowledge.doom_sync_pages d cross join lateral jsonb_array_elements(d.envelope->'payload'->'events') e where d.generation=g and e->>'kind'='revision' and e->>'externalId'=prev) then raise exception 'predecessor not revoked' using errcode='23514';end if;
 if (select count(*) from knowledge.doom_snapshots where generation=g)>=1000 then raise exception 'snapshot capacity' using errcode='23514';end if;
 insert into knowledge.doom_snapshots(generation,canonical_key,revision_id,previous_revision,snapshot_json,snapshot_hash) values(g,k,r,prev,p,h);return 'staged';
end $$;
create function knowledge.doom_store_load(g int) returns jsonb language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select case when knowledge.doom_store_scope(g) then jsonb_build_object('pages',coalesce((select jsonb_agg(to_jsonb(p) order by ordinal) from knowledge.doom_sync_pages p where generation=g),'[]'::jsonb),'acks',coalesce((select jsonb_agg(to_jsonb(a)) from knowledge.doom_sync_acks a where generation=g),'[]'::jsonb),'snapshots',coalesce((select jsonb_agg(to_jsonb(s)) from knowledge.doom_snapshots s where generation=g),'[]'::jsonb)) end
$$;
revoke all on knowledge.doom_sync_pages,knowledge.doom_sync_acks,knowledge.doom_snapshots from public,anon,authenticated,service_role,ske_read,ske_graph,ske_queue,ske_ingest,ske_review,ske_publish,ske_rights,ske_revoke,ske_graph_admin;
revoke all on function knowledge.doom_store_scope(int),knowledge.doom_commit_page(int,int,jsonb),knowledge.doom_commit_ack(int,uuid,jsonb),knowledge.doom_stage_snapshot(int,text,text,text,text,text),knowledge.doom_store_load(int) from public,anon,authenticated,service_role,ske_read;
grant execute on function knowledge.doom_store_scope(int),knowledge.doom_commit_page(int,int,jsonb),knowledge.doom_commit_ack(int,uuid,jsonb),knowledge.doom_stage_snapshot(int,text,text,text,text,text),knowledge.doom_store_load(int) to ske_doom_store;
reset role;
commit;
