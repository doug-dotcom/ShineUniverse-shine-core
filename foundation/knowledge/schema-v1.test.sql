\set ON_ERROR_STOP on
begin;
-- Synthetic CI only; schema candidate is installed on disposable Postgres.
create schema ske_test_private;
create table ske_test_private.private_fixture(id int);
revoke all on schema ske_test_private from public;
do $$
declare r text; n int;
begin
 select count(*) into n from pg_class c join pg_namespace s on s.oid=c.relnamespace where s.nspname='knowledge' and c.relkind='r' and c.relrowsecurity and c.relforcerowsecurity;
 if n<>15 then raise exception 'expected 15 forced RLS tables, got %',n; end if;
 foreach r in array array['anon','authenticated','service_role','ske_read'] loop
  if has_table_privilege(r,'knowledge.concepts','SELECT') or has_table_privilege(r,'knowledge.publication_snapshots','INSERT') then raise exception 'unexpected access: %',r; end if;
 end loop;
 foreach r in array array['ske_ingest','ske_review','ske_publish','ske_revoke','ske_read','ske_rights'] loop
  if has_schema_privilege(r,'foundation','USAGE') or has_schema_privilege(r,'ske_test_private','USAGE') or pg_has_role(r,'service_role','MEMBER') then raise exception 'cross-schema privilege: %',r; end if;
 end loop;
end $$;
set local role ske_ingest;
insert into knowledge.domains values ('00000000-0000-4000-8000-000000000001','synthetic');
insert into knowledge.concepts values ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','synthetic-concept');
insert into knowledge.concept_versions(id,concept_id,revision,locale,classification,summary,content_hash) values
 ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000002',1,'en-AU','public','Fictional fixture',repeat('a',64));
insert into knowledge.claims values ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000003','Synthetic claim','global','general',now()+interval '2 days','synthetic');
insert into knowledge.sources values ('00000000-0000-4000-8000-000000000005','https://example.invalid/fixture','Synthetic source',now());
insert into knowledge.source_rights values ('00000000-0000-4000-8000-000000000006','00000000-0000-4000-8000-000000000005','Synthetic licence','Fixture rights evidence',true,'Fixture attribution','global',now()+interval '2 days');
insert into knowledge.evidence values ('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000006','fixture locator','support',repeat('b',64));
do $$ begin
 begin insert into knowledge.verification_decisions(id,claim_id,reviewer_role,disposition,reason,policy_revision) values(gen_random_uuid(),'00000000-0000-4000-8000-000000000004','ske_review','approved','self approval','v1'); raise exception 'self approval succeeded'; exception when insufficient_privilege then null; end;
 begin update knowledge.concept_versions set summary='tampered'; raise exception 'mutation succeeded'; exception when insufficient_privilege then null; end;
 begin select * from ske_test_private.private_fixture; raise exception 'private read succeeded'; exception when insufficient_privilege then null; end;
 begin insert into knowledge.jobs(id,principal,idempotency_key,payload_hash,paid_cost) values(gen_random_uuid(),'fixture','1',repeat('a',64),1); raise exception 'paid job succeeded'; exception when check_violation then null; end;
end $$;
set local role ske_publish;
do $$ begin
 begin insert into knowledge.publication_snapshots(id,version_id,app_id,audience,territory,content_hash,valid_until) values(gen_random_uuid(),'00000000-0000-4000-8000-000000000003','doom','public','global',repeat('c',64),now()+interval '1 hour'); raise exception 'unreviewed publication succeeded'; exception when check_violation then null; end;
end $$;
set local role ske_review;
do $$ begin
 begin insert into knowledge.verification_decisions(id,claim_id,disposition,reason,policy_revision) values(gen_random_uuid(),'00000000-0000-4000-8000-000000000004','approved','No rights assessment','v1'); raise exception 'unassessed rights approved'; exception when check_violation then null; end;
end $$;
set local role ske_ingest;
do $$ begin
 begin insert into knowledge.source_assessments(rights_id,reliability,licence_class,asset_scope,terms_uri,proof_hash,disposition,review_until) values('00000000-0000-4000-8000-000000000006','primary','cc0','asset','https://example.invalid/terms',repeat('f',64),'quarantined',now()+interval '1 day'); raise exception 'ingest assessed rights'; exception when insufficient_privilege then null; end;
end $$;
set local role ske_rights;
do $$
declare lic text;
begin
 foreach lic in array array['unknown','restricted','cc-by-nc','cc-by-nd','cc-by-sa'] loop
 begin insert into knowledge.source_assessments(rights_id,reliability,licence_class,asset_scope,terms_uri,proof_hash,acquisition_allowed,adaptation_allowed,redistribution_allowed,third_party_cleared,attribution_checked,disposition,review_until) values('00000000-0000-4000-8000-000000000006','primary',lic,'fixture asset','https://example.invalid/terms',repeat('f',64),true,true,true,true,true,'approved',now()+interval '1 day'); raise exception 'restricted licence approved: %',lic; exception when check_violation then null; end;
 end loop;
 begin insert into knowledge.source_assessments(rights_id,reliability,licence_class,asset_scope,terms_uri,proof_hash,acquisition_allowed,adaptation_allowed,redistribution_allowed,third_party_cleared,attribution_checked,disposition,review_until) values('00000000-0000-4000-8000-000000000006','unverified','cc0','fixture asset','https://example.invalid/terms',repeat('f',64),true,true,true,true,true,'approved',now()+interval '1 day'); raise exception 'unverified source approved'; exception when check_violation then null; end;
 begin insert into knowledge.source_assessments(rights_id,reliability,licence_class,asset_scope,terms_uri,proof_hash,acquisition_allowed,adaptation_allowed,redistribution_allowed,third_party_cleared,attribution_checked,disposition,review_until) values('00000000-0000-4000-8000-000000000006','primary','cc-by','fixture asset','https://example.invalid/terms',repeat('f',64),true,true,true,true,false,'approved',now()+interval '1 day'); raise exception 'missing attribution approved'; exception when check_violation then null; end;
 begin insert into knowledge.source_assessments(rights_id,reliability,licence_class,asset_scope,terms_uri,proof_hash,acquisition_allowed,adaptation_allowed,redistribution_allowed,third_party_cleared,attribution_checked,disposition,review_until) values('00000000-0000-4000-8000-000000000006','primary','cc0','fixture asset','https://example.invalid/terms',repeat('f',64),true,true,true,true,true,'approved',now()+interval '3 days'); raise exception 'rights beyond licence expiry approved'; exception when check_violation then null; end;
end $$;
insert into knowledge.source_assessments(rights_id,reliability,licence_class,asset_scope,terms_uri,proof_hash,acquisition_allowed,adaptation_allowed,redistribution_allowed,third_party_cleared,attribution_checked,disposition,review_until) values('00000000-0000-4000-8000-000000000006','primary','cc0','fixture asset','https://example.invalid/terms',repeat('f',64),true,true,true,true,true,'approved',now()+interval '1 day');
set local role ske_review;
insert into knowledge.verification_decisions(id,claim_id,disposition,reason,policy_revision) values(gen_random_uuid(),'00000000-0000-4000-8000-000000000004','approved','Synthetic review','v1');
set local role ske_ingest;
do $$ begin
 begin insert into knowledge.claims values(gen_random_uuid(),'00000000-0000-4000-8000-000000000003','late claim','global','general',now()+interval '2 days','synthetic'); raise exception 'sealed claim append succeeded'; exception when check_violation then null; end;
end $$;
set local role ske_publish;
insert into knowledge.publication_snapshots(id,version_id,app_id,audience,territory,content_hash,valid_until) values(gen_random_uuid(),'00000000-0000-4000-8000-000000000003','doom','public','global',repeat('c',64),now()+interval '1 hour');
do $$ begin
 begin insert into knowledge.publication_snapshots(id,version_id,app_id,audience,territory,content_hash,valid_until) values(gen_random_uuid(),'00000000-0000-4000-8000-000000000003','doom','public','global',repeat('d',64),now()+interval '3 days'); raise exception 'expired rights allowed'; exception when check_violation then null; end;
end $$;
set local role ske_rights;
insert into knowledge.source_rights_withdrawals(rights_id,reason) values('00000000-0000-4000-8000-000000000006','synthetic withdrawal');
set local role ske_publish;
do $$ begin
 begin insert into knowledge.publication_snapshots(id,version_id,app_id,audience,territory,content_hash,valid_until) values(gen_random_uuid(),'00000000-0000-4000-8000-000000000003','doom','public','global',repeat('f',64),now()+interval '1 hour'); raise exception 'withdrawn rights publication succeeded'; exception when check_violation then null; end;
end $$;
set local role ske_revoke;
insert into knowledge.revocation_events(version_id,reason) values('00000000-0000-4000-8000-000000000003','withdrawn');
set local role ske_publish;
do $$ begin
 begin insert into knowledge.publication_snapshots(id,version_id,app_id,audience,territory,content_hash,valid_until) values(gen_random_uuid(),'00000000-0000-4000-8000-000000000003','doom','public','global',repeat('e',64),now()+interval '1 hour'); raise exception 'revoked publication succeeded'; exception when check_violation then null; end;
end $$;
reset role;
rollback;
select 'SKE GO 03 synthetic acceptance: PASS' as result;
