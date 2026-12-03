-- TGS003 GO04 disposable-only bounded revocation and retained archive.
begin;
set local role ske_owner;
set local search_path=pg_catalog,knowledge;
-- Outbox watermark only, no source/subject read exposed to graph role.
alter table knowledge.revocation_outbox drop constraint revocation_outbox_kind_check;
alter table knowledge.revocation_outbox add check(kind in ('rights','revision','supersession','edge','policy','reviewer-key'));
create policy outbox_watermark_read on knowledge.revocation_outbox for select to ske_graph using(true);
grant select(sequence) on knowledge.revocation_outbox to ske_graph;
create function knowledge.journal_reviewer_change() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin perform pg_advisory_xact_lock(74004::bigint);insert into knowledge.revocation_outbox(kind,subject) values('reviewer-key',new.key_id);return new;end $$;
create trigger reviewer_key_journal after insert on knowledge.reviewer_keys for each row execute function knowledge.journal_reviewer_change();
create trigger reviewer_withdraw_journal after insert on knowledge.reviewer_key_revocations for each row execute function knowledge.journal_reviewer_change();
grant execute on function knowledge.journal_reviewer_change() to ske_graph_admin,ske_revoke;
create table knowledge.revocation_scan_state(
 app text not null,generation int not null,checked_epoch bigint not null default -1,scan_epoch bigint,
 last_kind text,last_subject uuid,next_due bigint,
 primary key(app,generation),foreign key(app,generation) references knowledge.revocation_streams,
 check((last_kind is null)=(last_subject is null)),check(last_kind is null or last_kind in ('revision','edge'))
);
create table knowledge.revocation_archive(
 app text not null,generation int not null,sequence bigint not null check(sequence>0),
 kind text not null,subject_id uuid not null,external_id text not null,reason text not null check(reason='eligibility-lost'),recorded_ms bigint not null,
 primary key(app,generation,sequence),unique(app,generation,kind,subject_id),
 foreign key(app,generation,kind,subject_id) references knowledge.revocation_exposures(app,generation,kind,subject_id)
);
alter table knowledge.revocation_scan_state enable row level security;
alter table knowledge.revocation_scan_state force row level security;
alter table knowledge.revocation_archive enable row level security;
alter table knowledge.revocation_archive force row level security;
create policy scan_read on knowledge.revocation_scan_state for select to ske_graph using(knowledge.revocation_scope(app,generation));
create policy scan_insert on knowledge.revocation_scan_state for insert to ske_graph with check(knowledge.revocation_scope(app,generation));
create policy scan_update on knowledge.revocation_scan_state for update to ske_graph using(knowledge.revocation_scope(app,generation)) with check(knowledge.revocation_scope(app,generation));
grant select,insert on knowledge.revocation_scan_state to ske_graph;
grant update(checked_epoch,scan_epoch,last_kind,last_subject,next_due) on knowledge.revocation_scan_state to ske_graph;
create policy archive_read on knowledge.revocation_archive for select to ske_graph using(knowledge.revocation_scope(app,generation));
create policy archive_insert on knowledge.revocation_archive for insert to ske_graph with check(knowledge.revocation_scope(app,generation));
grant select,insert on knowledge.revocation_archive to ske_graph;
create policy acknowledged_hot_delete on knowledge.revocation_deliveries for delete to ske_graph using(knowledge.revocation_scope(app,generation));
grant delete on knowledge.revocation_deliveries to ske_graph;
create index ske_revocation_expiry_idx on knowledge.revocation_exposures(app,generation,valid_until_ms);
create index ske_revocation_external_revision_idx on knowledge.reviewed_pins(app,generation,knowledge.external_revision_id(version_id,content_hash));
-- Exact acknowledged archive row is mandatory before deleting a hot row; archive is immutable.
create function knowledge.guard_revocation_archive() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_graph' or not exists(select 1 from knowledge.revocation_streams s where s.app=new.app and s.generation=new.generation and s.acknowledged>=new.sequence) or not exists(select 1 from knowledge.revocation_deliveries d where d.app=new.app and d.generation=new.generation and d.sequence=new.sequence and d.kind=new.kind and d.subject_id=new.subject_id and d.external_id=new.external_id and d.reason=new.reason and d.recorded_ms=new.recorded_ms) then raise exception 'archive requires exact acknowledged delivery' using errcode='23514';end if;return new;
end $$;
create trigger archive_gate before insert on knowledge.revocation_archive for each row execute function knowledge.guard_revocation_archive();
create function knowledge.guard_revocation_delete() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
begin
 perform pg_advisory_xact_lock(74004::bigint);
 if current_user<>'ske_graph' or not exists(select 1 from knowledge.revocation_archive a where a.app=old.app and a.generation=old.generation and a.sequence=old.sequence and a.kind=old.kind and a.subject_id=old.subject_id and a.external_id=old.external_id and a.reason=old.reason and a.recorded_ms=old.recorded_ms) then raise exception 'no exact archive' using errcode='23514';end if;return old;
end $$;
create trigger hot_delete_gate before delete on knowledge.revocation_deliveries for each row execute function knowledge.guard_revocation_delete();
create function knowledge.compact_revocations(p_app text,p_generation int,p_limit int) returns int language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare x knowledge.revocation_deliveries;n int:=0;a bigint;
begin
 if current_setting('transaction_isolation')<>'read committed' or current_user<>'ske_graph' or not knowledge.revocation_scope(p_app,p_generation) or p_limit is null or p_limit<1 or p_limit>100 then return null;end if;
 perform pg_advisory_xact_lock(74004::bigint);
 select acknowledged into a from knowledge.revocation_streams where app=p_app and generation=p_generation;
 for x in select * from knowledge.revocation_deliveries where app=p_app and generation=p_generation and sequence<=a order by sequence limit p_limit loop
 insert into knowledge.revocation_archive values(x.app,x.generation,x.sequence,x.kind,x.subject_id,x.external_id,x.reason,x.recorded_ms) on conflict do nothing;
 delete from knowledge.revocation_deliveries where app=x.app and generation=x.generation and sequence=x.sequence;n:=n+1;
 end loop;return n;
end $$;
create or replace function knowledge.register_revocation_exposure(p_app text,p_generation int,p_kind text,p_external text) returns boolean language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare sid uuid; expiry bigint;
begin
 if current_setting('transaction_isolation')<>'read committed' or current_user<>'ske_graph' or p_kind not in ('revision','edge') or p_external is null or p_external !~ '^[0-9a-f]{64}$' then return false;end if;
 perform pg_advisory_xact_lock(74004::bigint);
 if not knowledge.graph_app_allowed(p_app,p_generation) then return false;end if;
 if p_kind='revision' then
 select p.id,p.valid_until_ms into sid,expiry from knowledge.reviewed_pins p where p.app=p_app and p.generation=p_generation and knowledge.external_revision_id(p.version_id,p.content_hash)=p_external and knowledge.pin_current(p);
 else select e.id,e.valid_until_ms into sid,expiry from knowledge.reviewed_edges e where e.app=p_app and e.generation=p_generation and e.edge_hash=p_external and knowledge.edge_current(e);end if;
 if sid is null then return false;end if;
 insert into knowledge.revocation_streams(app,generation) values(p_app,p_generation) on conflict do nothing;
 if exists(select 1 from knowledge.revocation_deliveries where app=p_app and generation=p_generation and kind=p_kind and subject_id=sid) or exists(select 1 from knowledge.revocation_archive where app=p_app and generation=p_generation and kind=p_kind and subject_id=sid) then return false;end if;
 if not exists(select 1 from knowledge.revocation_exposures where app=p_app and generation=p_generation and kind=p_kind and subject_id=sid) and (select count(*) from knowledge.revocation_exposures where app=p_app and generation=p_generation)>=1000 then return false;end if;
 insert into knowledge.revocation_exposures values(p_app,p_generation,p_kind,sid,p_external,expiry) on conflict do nothing;
 if found then insert into knowledge.revocation_scan_state(app,generation) values(p_app,p_generation) on conflict do nothing; update knowledge.revocation_scan_state set checked_epoch=-1,scan_epoch=null,last_kind=null,last_subject=null,next_due=null where app=p_app and generation=p_generation;end if;return true;
end $$;
create function knowledge.revocation_watermark() returns bigint language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select coalesce(max(sequence),0) from knowledge.revocation_outbox
$$;
create function knowledge.revocation_head(p_app text,p_generation int) returns bigint language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select greatest(coalesce((select max(sequence) from knowledge.revocation_deliveries where app=p_app and generation=p_generation),0),coalesce((select max(sequence) from knowledge.revocation_archive where app=p_app and generation=p_generation),0))
$$;
-- Coalesce committed mutations to watermark, keyset-scan at most 20 outstanding exposures per poll.
-- No fresh checkpoint until complete scan of the current watermark and due expiries.
create or replace function knowledge.refresh_revocations(p_app text,p_generation int) returns bigint language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare x knowledge.revocation_exposures;s knowledge.revocation_scan_state;n bigint;epoch bigint;scoped boolean;scanned int:=0;t bigint;
begin
 if current_setting('transaction_isolation')<>'read committed' or current_user<>'ske_graph' or not knowledge.revocation_scope(p_app,p_generation) then return null;end if;
 perform pg_advisory_xact_lock(74004::bigint);
 insert into knowledge.revocation_streams(app,generation) values(p_app,p_generation) on conflict do nothing;
 insert into knowledge.revocation_scan_state(app,generation) values(p_app,p_generation) on conflict do nothing;
 select * into s from knowledge.revocation_scan_state where app=p_app and generation=p_generation;
 epoch:=knowledge.revocation_watermark();n:=knowledge.revocation_head(p_app,p_generation);t:=knowledge.now_ms();
 if s.scan_epoch is null and s.checked_epoch=epoch and (s.next_due is null or s.next_due>t) then return n;end if;
 if s.scan_epoch is distinct from epoch then s.scan_epoch:=epoch;s.last_kind:=null;s.last_subject:=null;s.next_due:=null;end if;
 scoped:=knowledge.graph_app_allowed(p_app,p_generation);
 for x in select e.* from knowledge.revocation_exposures e where e.app=p_app and e.generation=p_generation and (s.last_kind is null or (e.kind,e.subject_id)>(s.last_kind,s.last_subject)) and not exists(select 1 from knowledge.revocation_deliveries d where d.app=e.app and d.generation=e.generation and d.kind=e.kind and d.subject_id=e.subject_id) and not exists(select 1 from knowledge.revocation_archive a where a.app=e.app and a.generation=e.generation and a.kind=e.kind and a.subject_id=e.subject_id) order by e.kind,e.subject_id limit 20 loop
 scanned:=scanned+1;s.last_kind:=x.kind;s.last_subject:=x.subject_id;
 if not scoped or x.valid_until_ms<=t or (x.kind='revision' and not exists(select 1 from knowledge.reviewed_pins p where p.id=x.subject_id and knowledge.pin_current(p))) or (x.kind='edge' and not exists(select 1 from knowledge.reviewed_edges e where e.id=x.subject_id and knowledge.edge_current(e))) then
 n:=n+1;insert into knowledge.revocation_deliveries values(p_app,p_generation,n,x.kind,x.subject_id,x.external_id,'eligibility-lost',knowledge.now_ms());
 else s.next_due:=least(s.next_due,x.valid_until_ms);end if;
 end loop;
 if scanned<20 then s.checked_epoch:=epoch;s.scan_epoch:=null;s.last_kind:=null;s.last_subject:=null;end if;
 update knowledge.revocation_scan_state set checked_epoch=s.checked_epoch,scan_epoch=s.scan_epoch,last_kind=s.last_kind,last_subject=s.last_subject,next_due=s.next_due where app=p_app and generation=p_generation;
 return n;
end $$;
create function knowledge.revocation_page_v2(p_app text,p_generation int,p_after bigint,p_limit int,p_ceiling bigint default null) returns jsonb language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare head bigint;ceiling bigint;last_delivered bigint;through_seq bigint;events jsonb;t bigint;expires bigint;pending boolean;
begin
 if p_after is null or p_after<0 or p_limit is null or p_limit<1 or p_limit>20 or (p_ceiling is not null and p_ceiling<p_after) then return null;end if;
 head:=knowledge.refresh_revocations(p_app,p_generation);if head is null then return null;end if;
 select delivered into last_delivered from knowledge.revocation_streams where app=p_app and generation=p_generation;
 if p_after>last_delivered or (p_ceiling is not null and p_ceiling>head) then return null;end if;
 ceiling:=coalesce(p_ceiling,head);
 select coalesce(jsonb_agg(jsonb_build_object('sequence',d.sequence,'kind',d.kind,'externalId',d.external_id,'reason',d.reason) order by d.sequence),'[]'::jsonb),coalesce(max(d.sequence),p_after) into events,through_seq from (
 select sequence,kind,external_id,reason from knowledge.revocation_deliveries where app=p_app and generation=p_generation and sequence>p_after and sequence<=ceiling
 union all select sequence,kind,external_id,reason from knowledge.revocation_archive where app=p_app and generation=p_generation and sequence>p_after and sequence<=ceiling order by sequence limit p_limit
 )d;
 if through_seq<>p_after+jsonb_array_length(events) or exists(select 1 from jsonb_array_elements(events) with ordinality q(e,i) where (e->>'sequence')::bigint<>p_after+i) or (through_seq<ceiling and jsonb_array_length(events)<p_limit) then return null;end if;
 update knowledge.revocation_streams set delivered=greatest(delivered,through_seq) where app=p_app and generation=p_generation;
 t:=knowledge.now_ms();
 select (scan_epoch is not null or checked_epoch<>knowledge.revocation_watermark() or (next_due is not null and next_due<=t)) into pending from knowledge.revocation_scan_state where app=p_app and generation=p_generation;
 select least(g.valid_until_ms,t+60000,s.next_due) into expires from knowledge.graph_app_grants g join knowledge.revocation_scan_state s using(app,generation) where g.app=p_app and g.generation=p_generation;
 return jsonb_build_object('app',p_app,'generation',p_generation,'after',p_after,'through',through_seq,'head',ceiling,'currentHead',head,'pending',pending,'events',events,'checkedAt',t,'checkpointUntil',case when not pending and knowledge.graph_app_allowed(p_app,p_generation) and through_seq=head and expires>t then expires else null end,'synthetic',true);
end $$;
-- Legacy v1 clients still fail closed and may retry bounded sweeps on later syncs.
create or replace function knowledge.revocation_page(p_app text,p_generation int,p_after bigint,p_limit int) returns jsonb language sql volatile security invoker set search_path=pg_catalog,knowledge as $$
 select knowledge.revocation_page_v2(p_app,p_generation,p_after,p_limit,null)-'currentHead'-'pending'
$$;
revoke all on knowledge.revocation_scan_state,knowledge.revocation_archive from public,anon,authenticated,service_role,ske_read,ske_queue,ske_ingest,ske_review,ske_doom_store;
revoke all on function knowledge.journal_reviewer_change(),knowledge.guard_revocation_archive(),knowledge.guard_revocation_delete(),knowledge.compact_revocations(text,int,int),knowledge.revocation_watermark(),knowledge.revocation_head(text,int),knowledge.revocation_page_v2(text,int,bigint,int,bigint) from public,anon,authenticated,service_role,ske_read;
grant execute on function knowledge.guard_revocation_archive(),knowledge.guard_revocation_delete(),knowledge.compact_revocations(text,int,int),knowledge.revocation_watermark(),knowledge.revocation_head(text,int),knowledge.revocation_page_v2(text,int,bigint,int,bigint) to ske_graph;
reset role;
commit;
