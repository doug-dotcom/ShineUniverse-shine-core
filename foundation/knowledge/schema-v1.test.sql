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
 if n<>16 then raise exception 'expected 16 forced RLS tables, got %',n; end if;
 select count(*) into n from pg_indexes where schemaname='knowledge' and indexname in ('ske_concepts_domain_key_idx','ske_claims_version_idx','ske_evidence_claim_idx','ske_evidence_rights_idx','ske_relationships_from_idx','ske_relationships_to_idx','ske_revocations_version_idx','ske_snapshots_app_version_idx');
 if n<>8 then raise exception 'expected 8 SKE retrieval indexes, got %',n; end if;
 foreach r in array array['anon','authenticated','service_role','ske_read'] loop
  if has_table_privilege(r,'knowledge.concepts','SELECT') or has_table_privilege(r,'knowledge.publication_snapshots','INSERT') then raise exception 'unexpected access: %',r; end if;
 end loop;
 foreach r in array array['ske_ingest','ske_review','ske_publish','ske_revoke','ske_read','ske_rights'] loop
  if has_schema_privilege(r,'foundation','USAGE') or has_schema_privilege(r,'ske_test_private','USAGE') or pg_has_role(r,'service_role','MEMBER') then raise exception 'cross-schema privilege: %',r; end if;
 end loop;
end $$;
set local role ske_ingest;
insert into knowledge.domains values ('00000000-0000-4000-8000-000000000001','synthetic');
insert into knowledge.concepts values ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','synthetic:synthetic-concept:en-AU:global:general');
insert into knowledge.concept_versions(id,concept_id,revision,locale,classification,summary,content_hash) values
 ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000002',1,'en-AU','public','Fictional fixture',encode(sha256(convert_to(knowledge.canonical_candidate_json('synthetic:synthetic-concept:en-AU:global:general','synthetic','en-AU','global','general','Fictional fixture','[{"proposition":"Synthetic claim","locator":"fixture locator","uncertainty":"synthetic","sourceUri":"https://example.invalid/fixture","rightsId":"00000000-0000-4000-8000-000000000006","proofHash":"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"}]'::jsonb,'Fixture attribution'),'UTF8')),'hex'));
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
 begin insert into knowledge.source_assessments(rights_id,reliability,licence_class,origin_group,asset_scope,terms_uri,proof_hash,disposition,review_until) values('00000000-0000-4000-8000-000000000006','primary','cc0','origin-a','asset','https://example.invalid/terms',repeat('f',64),'quarantined',now()+interval '1 day'); raise exception 'ingest assessed rights'; exception when insufficient_privilege then null; end;
end $$;
set local role ske_rights;
do $$
declare lic text;
begin
 foreach lic in array array['unknown','restricted','cc-by-nc','cc-by-nd','cc-by-sa'] loop
 begin insert into knowledge.source_assessments(rights_id,reliability,licence_class,origin_group,asset_scope,terms_uri,proof_hash,acquisition_allowed,adaptation_allowed,redistribution_allowed,third_party_cleared,attribution_checked,disposition,review_until) values('00000000-0000-4000-8000-000000000006','primary',lic,'origin-a','fixture asset','https://example.invalid/terms',repeat('f',64),true,true,true,true,true,'approved',now()+interval '1 day'); raise exception 'restricted licence approved: %',lic; exception when check_violation then null; end;
 end loop;
 begin insert into knowledge.source_assessments(rights_id,reliability,licence_class,origin_group,asset_scope,terms_uri,proof_hash,acquisition_allowed,adaptation_allowed,redistribution_allowed,third_party_cleared,attribution_checked,disposition,review_until) values('00000000-0000-4000-8000-000000000006','unverified','cc0','origin-a','fixture asset','https://example.invalid/terms',repeat('f',64),true,true,true,true,true,'approved',now()+interval '1 day'); raise exception 'unverified source approved'; exception when check_violation then null; end;
 begin insert into knowledge.source_assessments(rights_id,reliability,licence_class,origin_group,asset_scope,terms_uri,proof_hash,acquisition_allowed,adaptation_allowed,redistribution_allowed,third_party_cleared,attribution_checked,disposition,review_until) values('00000000-0000-4000-8000-000000000006','primary','cc-by','origin-a','fixture asset','https://example.invalid/terms',repeat('f',64),true,true,true,true,false,'approved',now()+interval '1 day'); raise exception 'missing attribution approved'; exception when check_violation then null; end;
 begin insert into knowledge.source_assessments(rights_id,reliability,licence_class,origin_group,asset_scope,terms_uri,proof_hash,acquisition_allowed,adaptation_allowed,redistribution_allowed,third_party_cleared,attribution_checked,disposition,review_until) values('00000000-0000-4000-8000-000000000006','primary','cc0','origin-a','fixture asset','https://example.invalid/terms',repeat('f',64),true,true,true,true,true,'approved',now()+interval '3 days'); raise exception 'rights beyond licence expiry approved'; exception when check_violation then null; end;
end $$;
insert into knowledge.source_assessments(rights_id,reliability,licence_class,origin_group,asset_scope,terms_uri,proof_hash,acquisition_allowed,adaptation_allowed,redistribution_allowed,third_party_cleared,attribution_checked,disposition,review_until) values('00000000-0000-4000-8000-000000000006','primary','cc0','origin-a','fixture asset','https://example.invalid/terms',repeat('f',64),true,true,true,true,true,'approved',now()+interval '1 day');
set local role ske_review;
do $$ begin
 begin insert into knowledge.verification_decisions(id,claim_id,disposition,reason,policy_revision) values(gen_random_uuid(),'00000000-0000-4000-8000-000000000004','approved','Only one source','ske-verification-v1'); raise exception 'single source approved'; exception when check_violation then null; end;
end $$;
set local role ske_ingest;
insert into knowledge.sources values
 ('00000000-0000-4000-8000-000000000008','https://example.invalid/duplicate-origin','Second fixture',now()),
 ('00000000-0000-4000-8000-000000000009','https://example.invalid/independent-origin','Third fixture',now());
insert into knowledge.source_rights values
 ('00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000008','Synthetic licence','Fixture rights evidence',true,'Fixture attribution','global',now()+interval '2 days'),
 ('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000009','Synthetic licence','Fixture rights evidence',true,'Fixture attribution','global',now()+interval '2 days');
insert into knowledge.evidence values ('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000008','00000000-0000-4000-8000-000000000010','fixture locator','support',repeat('b',64));
set local role ske_rights;
insert into knowledge.source_assessments(rights_id,reliability,licence_class,origin_group,asset_scope,terms_uri,proof_hash,acquisition_allowed,adaptation_allowed,redistribution_allowed,third_party_cleared,attribution_checked,disposition,review_until) values
 ('00000000-0000-4000-8000-000000000010','primary','cc0','origin-a','fixture asset','https://example.invalid/terms',repeat('f',64),true,true,true,true,true,'approved',now()+interval '1 day'),
 ('00000000-0000-4000-8000-000000000011','primary','cc0','origin-b','fixture asset','https://example.invalid/terms',repeat('f',64),true,true,true,true,true,'approved',now()+interval '1 day');
set local role ske_review;
do $$ begin
 begin insert into knowledge.verification_decisions(id,claim_id,disposition,reason,policy_revision) values(gen_random_uuid(),'00000000-0000-4000-8000-000000000004','approved','Duplicate origin','ske-verification-v1'); raise exception 'same origin approved'; exception when check_violation then null; end;
end $$;
set local role ske_ingest;
insert into knowledge.evidence values ('00000000-0000-4000-8000-000000000013','00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000011','fixture locator','support',repeat('b',64));
set local role ske_review;
do $$ begin
 begin insert into knowledge.verification_decisions(id,claim_id,disposition,reason,policy_revision) values(gen_random_uuid(),'00000000-0000-4000-8000-000000000004','approved','Old policy','v1'); raise exception 'old policy approved'; exception when check_violation then null; end;
end $$;
insert into knowledge.verification_decisions(id,claim_id,disposition,reason,policy_revision) values(gen_random_uuid(),'00000000-0000-4000-8000-000000000004','approved','Synthetic review','ske-verification-v1');
set local role ske_ingest;
do $$ begin
 begin insert into knowledge.claims values(gen_random_uuid(),'00000000-0000-4000-8000-000000000003','late claim','global','general',now()+interval '2 days','synthetic'); raise exception 'sealed claim append succeeded'; exception when check_violation then null; end;
end $$;
set local role ske_publish;
do $$ begin
 begin insert into knowledge.publication_snapshots(id,version_id,app_id,audience,territory,content_hash,valid_until) select gen_random_uuid(),id,'doom','public','global',content_hash,now()+interval '1 hour' from knowledge.concept_versions where id='00000000-0000-4000-8000-000000000003'; raise exception 'publication without receipt'; exception when check_violation then null; end;
 begin insert into knowledge.revision_receipts(id,version_id,content_hash,manifest_hash,receipt_hash,policy,valid_until)
 select '00000000-0000-4000-8000-000000000014',v.id,v.content_hash,knowledge.review_manifest_digest(v.id),
 knowledge.receipt_digest('00000000-0000-4000-8000-000000000014',v.id,v.content_hash,knowledge.review_manifest_digest(v.id),current_user,session_user,'ske-verification-v1',now()+interval '2 hours'),'ske-verification-v1',now()+interval '2 hours'
 from knowledge.concept_versions v where v.id='00000000-0000-4000-8000-000000000003'; raise exception 'publisher forged receipt'; exception when insufficient_privilege then null; end;
end $$;
set local role ske_review;
do $$ begin
 begin insert into knowledge.revision_receipts(id,version_id,content_hash,manifest_hash,receipt_hash,policy,valid_until,issuer_session) select '00000000-0000-4000-8000-000000000014',id,content_hash,knowledge.review_manifest_digest(id),knowledge.receipt_digest('00000000-0000-4000-8000-000000000014',id,content_hash,knowledge.review_manifest_digest(id),current_user,'forged-session','ske-verification-v1',now()+interval '2 hours'),'ske-verification-v1',now()+interval '2 hours','forged-session' from knowledge.concept_versions where id='00000000-0000-4000-8000-000000000003'; raise exception 'forged issuer session accepted'; exception when check_violation then null; end;
 begin insert into knowledge.revision_receipts(id,version_id,content_hash,manifest_hash,receipt_hash,policy,valid_until) select '00000000-0000-4000-8000-000000000014',id,content_hash,knowledge.review_manifest_digest(id),repeat('f',64),'ske-verification-v1',now()+interval '2 hours' from knowledge.concept_versions where id='00000000-0000-4000-8000-000000000003'; raise exception 'arbitrary receipt digest accepted'; exception when check_violation then null; end;
 begin insert into knowledge.revision_receipts(id,version_id,content_hash,manifest_hash,receipt_hash,policy,valid_until) select '00000000-0000-4000-8000-000000000014',id,content_hash,repeat('f',64),knowledge.receipt_digest('00000000-0000-4000-8000-000000000014',id,content_hash,repeat('f',64),current_user,session_user,'ske-verification-v1',now()+interval '2 hours'),'ske-verification-v1',now()+interval '2 hours' from knowledge.concept_versions where id='00000000-0000-4000-8000-000000000003'; raise exception 'altered manifest accepted'; exception when check_violation then null; end;
end $$;
insert into knowledge.revision_receipts(id,version_id,content_hash,manifest_hash,receipt_hash,policy,valid_until)
 select '00000000-0000-4000-8000-000000000014',v.id,v.content_hash,knowledge.review_manifest_digest(v.id),
 knowledge.receipt_digest('00000000-0000-4000-8000-000000000014',v.id,v.content_hash,knowledge.review_manifest_digest(v.id),current_user,session_user,'ske-verification-v1',now()+interval '2 hours'),'ske-verification-v1',now()+interval '2 hours'
 from knowledge.concept_versions v where v.id='00000000-0000-4000-8000-000000000003';
set local role ske_publish;
do $$ begin
 begin insert into knowledge.publication_snapshots(id,version_id,app_id,audience,territory,content_hash,valid_until,receipt_id) values(gen_random_uuid(),'00000000-0000-4000-8000-000000000003','doom','public','global',repeat('c',64),now()+interval '1 hour','00000000-0000-4000-8000-000000000014'); raise exception 'arbitrary content hash accepted'; exception when check_violation then null; end;
end $$;
insert into knowledge.publication_snapshots(id,version_id,app_id,audience,territory,content_hash,valid_until,receipt_id)
 select gen_random_uuid(),id,'doom','public','global',content_hash,now()+interval '1 hour','00000000-0000-4000-8000-000000000014' from knowledge.concept_versions where id='00000000-0000-4000-8000-000000000003';
do $$ begin
 begin insert into knowledge.publication_snapshots(id,version_id,app_id,audience,territory,content_hash,valid_until,receipt_id) select gen_random_uuid(),id,'doom','public','global',content_hash,now()+interval '3 days','00000000-0000-4000-8000-000000000014' from knowledge.concept_versions where id='00000000-0000-4000-8000-000000000003'; raise exception 'expired rights allowed'; exception when check_violation then null; end;
end $$;
savepoint supersession_fixture;
set local role ske_ingest;
insert into knowledge.concept_versions(id,concept_id,revision,locale,classification,summary,content_hash)
 values ('00000000-0000-4000-8000-000000000015','00000000-0000-4000-8000-000000000002',2,'en-AU','quarantined','New synthetic revision',repeat('d',64));
set local role ske_publish;
do $$ begin
 begin insert into knowledge.publication_snapshots(id,version_id,app_id,audience,territory,content_hash,valid_until,receipt_id) select gen_random_uuid(),id,'doom','public','global',content_hash,now()+interval '1 hour','00000000-0000-4000-8000-000000000014' from knowledge.concept_versions where id='00000000-0000-4000-8000-000000000003'; raise exception 'superseded version published'; exception when check_violation then null; end;
end $$;
rollback to supersession_fixture;
set local role ske_rights;
insert into knowledge.source_rights_withdrawals(rights_id,reason) values('00000000-0000-4000-8000-000000000006','synthetic withdrawal');
set local role ske_publish;
do $$ begin
 begin insert into knowledge.publication_snapshots(id,version_id,app_id,audience,territory,content_hash,valid_until,receipt_id) select gen_random_uuid(),id,'doom','public','global',content_hash,now()+interval '1 hour','00000000-0000-4000-8000-000000000014' from knowledge.concept_versions where id='00000000-0000-4000-8000-000000000003'; raise exception 'withdrawn rights publication succeeded'; exception when check_violation then null; end;
end $$;
set local role ske_revoke;
insert into knowledge.revocation_events(version_id,reason) values('00000000-0000-4000-8000-000000000003','withdrawn');
set local role ske_publish;
do $$ begin
 begin insert into knowledge.publication_snapshots(id,version_id,app_id,audience,territory,content_hash,valid_until,receipt_id) select gen_random_uuid(),id,'doom','public','global',content_hash,now()+interval '1 hour','00000000-0000-4000-8000-000000000014' from knowledge.concept_versions where id='00000000-0000-4000-8000-000000000003'; raise exception 'revoked publication succeeded'; exception when check_violation then null; end;
end $$;
reset role;
rollback;
select 'SKE GO 03 synthetic acceptance: PASS' as result;
