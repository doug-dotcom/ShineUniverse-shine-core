-- TGS-002 GO 06: disposable-only authoritative mutation journal and scoped invalidation delivery.
begin;
set local role ske_owner;
set local search_path=pg_catalog,knowledge;
create table knowledge.revocation_outbox(
 sequence bigint generated always as identity primary key,
 kind text not null check(kind in ('rights','revision','supersession','edge','policy')),
 subject text not null check(length(subject) between 1 and 200),
 recorded_ms bigint not null default knowledge.now_ms()
);
create table knowledge.revocation_streams(
 app text not null,generation int not null,delivered bigint not null default 0,acknowledged bigint not null default 0,
 primary key(app,generation),foreign key(app,generation) references knowledge.graph_app_grants,
 check(acknowledged>=0 and delivered>=acknowledged)
);
create table knowledge.revocation_exposures(
 app text not null,generation int not null,kind text not null check(kind in ('revision','edge')),
 subject_id uuid not null,external_id text not null check(external_id ~ '^[0-9a-f]{64}$'),
 valid_until_ms bigint not null,
 primary key(app,generation,kind,subject_id),unique(app,generation,kind,external_id),
 foreign key(app,generation) references knowledge.revocation_streams
);
create table knowledge.revocation_deliveries(
 app text not null,generation int not null,sequence bigint not null check(sequence>0),
 kind text not null,subject_id uuid not null,external_id text not null,
 reason text not null check(reason='eligibility-lost'),recorded_ms bigint not null,
 primary key(app,generation,sequence),unique(app,generation,kind,subject_id),
 foreign key(app,generation,kind,subject_id) references knowledge.revocation_exposures(app,generation,kind,subject_id)
);
create index ske_revocation_exposure_scope_idx on knowledge.revocation_exposures(app,generation,kind);
create function knowledge.revocation_scope(p_app text,p_generation int) returns boolean language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select exists(select 1 from knowledge.graph_app_grants g where g.app=p_app and g.generation=p_generation and g.principal=session_user)
$$;
do $$ declare t text;begin
 foreach t in array array['revocation_outbox','revocation_streams','revocation_exposures','revocation_deliveries'] loop
 execute format('alter table knowledge.%I enable row level security',t);execute format('alter table knowledge.%I force row level security',t);
 end loop;
 foreach t in array array['revocation_streams','revocation_exposures','revocation_deliveries'] loop
 execute format('create policy scoped_revocation_read on knowledge.%I for select to ske_graph using(knowledge.revocation_scope(app,generation))',t);
 execute format('create policy scoped_revocation_insert on knowledge.%I for insert to ske_graph with check(knowledge.revocation_scope(app,generation))',t);
 execute format('grant select,insert on knowledge.%I to ske_graph',t);
 end loop;
end $$;
create policy stream_update on knowledge.revocation_streams for update to ske_graph using(knowledge.revocation_scope(app,generation)) with check(knowledge.revocation_scope(app,generation));
grant update(delivered,acknowledged) on knowledge.revocation_streams to ske_graph;
create policy outbox_insert on knowledge.revocation_outbox for insert to ske_rights,ske_revoke,ske_ingest,ske_graph_admin with check(true);
grant insert(kind,subject) on knowledge.revocation_outbox to ske_rights,ske_revoke,ske_ingest,ske_graph_admin;
grant usage on sequence knowledge.revocation_outbox_sequence_seq to ske_rights,ske_revoke,ske_ingest,ske_graph_admin;
create function knowledge.journal_revocation() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 -- Same lock as source, revision, grant and edge mutation guards: sequence allocation is commit-ordered; rollback gaps allowed.
 perform pg_advisory_xact_lock(74004::bigint);
 if tg_table_name='source_rights_withdrawals' then insert into knowledge.revocation_outbox(kind,subject) values('rights',new.rights_id::text);
 elsif tg_table_name='revocation_events' then insert into knowledge.revocation_outbox(kind,subject) values('revision',new.version_id::text);
 elsif tg_table_name='concept_versions' then if new.revision>1 then insert into knowledge.revocation_outbox(kind,subject) values('supersession',new.concept_id::text);end if;
 elsif tg_table_name='edge_withdrawals' then insert into knowledge.revocation_outbox(kind,subject) values('edge',new.edge_id::text);
 elsif tg_table_name='graph_app_grants' then insert into knowledge.revocation_outbox(kind,subject) values('policy',new.app||':'||new.generation::text);
 end if;return new;
end $$;
create trigger ske_journal_rights after insert on knowledge.source_rights_withdrawals for each row execute function knowledge.journal_revocation();
create trigger ske_journal_revision after insert on knowledge.revocation_events for each row execute function knowledge.journal_revocation();
create trigger ske_journal_supersession after insert on knowledge.concept_versions for each row execute function knowledge.journal_revocation();
create trigger ske_journal_edge after insert on knowledge.edge_withdrawals for each row execute function knowledge.journal_revocation();
create trigger ske_journal_policy after insert on knowledge.graph_app_grants for each row execute function knowledge.journal_revocation();
create function knowledge.external_revision_id(v uuid,h text) returns text language sql immutable security invoker set search_path=pg_catalog,knowledge as $$
 select encode(sha256(convert_to('["ske-db-revision-v1",'||to_json(v::text)::text||','||to_json(h)::text||']','UTF8')),'hex')
$$;
create function knowledge.register_revocation_exposure(p_app text,p_generation int,p_kind text,p_external text) returns boolean language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare sid uuid; expiry bigint;
begin
 if current_user<>'ske_graph' or p_kind not in ('revision','edge') or p_external is null or p_external !~ '^[0-9a-f]{64}$' then return false;end if;
 perform pg_advisory_xact_lock(74004::bigint);
 if not knowledge.graph_app_allowed(p_app,p_generation) then return false;end if;
 if p_kind='revision' then
 select p.id,p.valid_until_ms into sid,expiry from knowledge.reviewed_pins p where p.app=p_app and p.generation=p_generation and knowledge.external_revision_id(p.version_id,p.content_hash)=p_external and knowledge.pin_current(p);
 else select e.id,e.valid_until_ms into sid,expiry from knowledge.reviewed_edges e where e.app=p_app and e.generation=p_generation and e.edge_hash=p_external and knowledge.edge_current(e);end if;
 if sid is null then return false;end if;
 insert into knowledge.revocation_streams(app,generation) values(p_app,p_generation) on conflict do nothing;
 if exists(select 1 from knowledge.revocation_deliveries where app=p_app and generation=p_generation and kind=p_kind and subject_id=sid) then return false;end if;
 if not exists(select 1 from knowledge.revocation_exposures where app=p_app and generation=p_generation and kind=p_kind and subject_id=sid) and (select count(*) from knowledge.revocation_exposures where app=p_app and generation=p_generation)>=1000 then return false;end if;
 insert into knowledge.revocation_exposures values(p_app,p_generation,p_kind,sid,p_external,expiry) on conflict do nothing;return true;
end $$;
create function knowledge.refresh_revocations(p_app text,p_generation int) returns bigint language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare x knowledge.revocation_exposures;n bigint;current_scope boolean;
begin
 if current_user<>'ske_graph' or not knowledge.revocation_scope(p_app,p_generation) then return null;end if;
 perform pg_advisory_xact_lock(74004::bigint);
 insert into knowledge.revocation_streams(app,generation) values(p_app,p_generation) on conflict do nothing;
 select coalesce(max(sequence),0) into n from knowledge.revocation_deliveries where app=p_app and generation=p_generation;
 current_scope:=knowledge.graph_app_allowed(p_app,p_generation);
 for x in select * from knowledge.revocation_exposures e where e.app=p_app and e.generation=p_generation and not exists(select 1 from knowledge.revocation_deliveries d where d.app=e.app and d.generation=e.generation and d.kind=e.kind and d.subject_id=e.subject_id) order by e.kind,e.subject_id loop
 if not current_scope or x.valid_until_ms<=knowledge.now_ms()
 or (x.kind='revision' and not exists(select 1 from knowledge.reviewed_pins p where p.id=x.subject_id and knowledge.pin_current(p)))
 or (x.kind='edge' and not exists(select 1 from knowledge.reviewed_edges e where e.id=x.subject_id and knowledge.edge_current(e))) then
 n:=n+1;insert into knowledge.revocation_deliveries values(p_app,p_generation,n,x.kind,x.subject_id,x.external_id,'eligibility-lost',knowledge.now_ms());
 end if;end loop;return n;
end $$;
create function knowledge.revocation_page(p_app text,p_generation int,p_after bigint,p_limit int) returns jsonb language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare head bigint;last_delivered bigint;through_seq bigint;events jsonb;t bigint;expires bigint;active boolean;
begin
 if p_after is null or p_after<0 or p_limit is null or p_limit<1 or p_limit>20 then return null;end if;
 head:=knowledge.refresh_revocations(p_app,p_generation);if head is null then return null;end if;
 select delivered into last_delivered from knowledge.revocation_streams where app=p_app and generation=p_generation;
 if p_after>last_delivered then return null;end if;
 select coalesce(jsonb_agg(jsonb_build_object('sequence',d.sequence,'kind',d.kind,'externalId',d.external_id,'reason',d.reason) order by d.sequence),'[]'::jsonb),coalesce(max(d.sequence),p_after) into events,through_seq from (select * from knowledge.revocation_deliveries where app=p_app and generation=p_generation and sequence>p_after order by sequence limit p_limit)d;
 update knowledge.revocation_streams set delivered=greatest(delivered,through_seq) where app=p_app and generation=p_generation;
 t:=knowledge.now_ms();active:=knowledge.graph_app_allowed(p_app,p_generation);
 select least(valid_until_ms,t+60000) into expires from knowledge.graph_app_grants where app=p_app and generation=p_generation;
 return jsonb_build_object('app',p_app,'generation',p_generation,'after',p_after,'through',through_seq,'head',head,'events',events,'checkedAt',t,'checkpointUntil',case when active and through_seq=head and expires>t then expires else null end,'synthetic',true);
end $$;
create function knowledge.ack_revocations(p_app text,p_generation int,p_sequence bigint) returns bigint language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare n bigint;
begin
 if current_user<>'ske_graph' or not knowledge.revocation_scope(p_app,p_generation) or p_sequence is null or p_sequence<0 then return null;end if;
 perform pg_advisory_xact_lock(74004::bigint);
 update knowledge.revocation_streams set acknowledged=greatest(acknowledged,p_sequence) where app=p_app and generation=p_generation and p_sequence<=delivered returning acknowledged into n;
 return n;
end $$;
revoke all on knowledge.revocation_outbox,knowledge.revocation_streams,knowledge.revocation_exposures,knowledge.revocation_deliveries from public,anon,authenticated,service_role,ske_read,ske_queue;
revoke all on all functions in schema knowledge from public,anon,authenticated,service_role,ske_read;
grant execute on function knowledge.journal_revocation(),knowledge.now_ms() to ske_rights,ske_revoke,ske_ingest,ske_graph_admin;
grant execute on function knowledge.revocation_scope(text,int),knowledge.external_revision_id(uuid,text),knowledge.register_revocation_exposure(text,int,text,text),knowledge.refresh_revocations(text,int),knowledge.revocation_page(text,int,bigint,int),knowledge.ack_revocations(text,int,bigint) to ske_graph;
reset role;
commit;
