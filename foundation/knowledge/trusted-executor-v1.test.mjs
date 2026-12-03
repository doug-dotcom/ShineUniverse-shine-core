import {createTrustedExecutor,executorContracts} from './trusted-executor-v1.mjs';
import {createDurableAcquisitionAdapter} from './durable-acquisition-v1.mjs';
import {createSignedReviewAdapter,reviewerFingerprint,verifyIndividualReview,signIndividualReview} from './signed-review-v1.mjs';
import {createCorrectionIntakeAdapter} from './correction-intake-v1.mjs';
import {createDurableRevocationService,createRevocationGuard} from './durable-revocation-v1.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createDoomSnapshotStore,createDurableDoomConsumer} from './durable-doom-v1.mjs';
import {validCard} from './fixtures/doom-card-validator.pinned.mjs';
import {createSkeGateway,createScopedGatewayExecutor,createGatewayNonceConsumer,signSyntheticGatewayRequest} from './ske-gateway-v1.mjs';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {verifySyntheticTransfer} from './transfer-integrity-v1.mjs';
import {createDurableGraphAdapter,persistentRevisionId} from './durable-graph-v1.mjs';
import {execFileSync} from 'node:child_process';
import {createDurableVerificationAdapter} from './durable-verification-v1.mjs';
import {createAcquisitionEngine} from './acquisition-v1.mjs';
import {createVerificationEngine,canonicalDigest} from './verification-v1.mjs';
if(process.env.SKE_DISPOSABLE_POSTGRES!=='1'||process.env.PGHOST!=='localhost'||process.env.PGDATABASE!=='postgres'||process.env.PGUSER!=='postgres')throw Error('disposable PostgreSQL required');
const args=['-X','-qAt','-v','ON_ERROR_STOP=1'];
const literal=x=>x===null?'null':typeof x==='number'||typeof x==='boolean'?String(x):"'"+String(x).replaceAll("'","''")+"'";
const run=(sql,role='postgres',actor=null)=>execFileSync('psql',args,{input:(actor?'set session authorization '+actor+';\n':'')+'set role '+role+';\n'+sql,encoding:'utf8',timeout:15000,maxBuffer:1024*1024,stdio:['pipe','pipe','pipe']}).trim();
const row=(sql,role,actor)=>JSON.parse(run(sql,role,actor));
let count=0;const check=(b,name)=>{if(!b)throw Error(name);count++;console.log('PASS '+name)};
const denied=async(f,name)=>{let ok=false;try{await f()}catch(e){ok=true}check(ok,name)};
const author='ske_exec_fixture_author',reviewer='ske_exec_fixture_reviewer';
run('create role '+author+' nologin; create role '+reviewer+' nologin; grant ske_ingest,ske_review to '+author+'; grant ske_review to '+reviewer+';');
const ids=['00000000-0000-4000-8000-000000000901','00000000-0000-4000-8000-000000000902'];
const rightsIds=['00000000-0000-4000-8000-000000000911','00000000-0000-4000-8000-000000000912'];
const uris=['https://example.invalid/executor-original','https://example.invalid/executor-support'];
const proof='a'.repeat(64);
for(let i=0;i<2;i++){
 run('insert into knowledge.sources values('+[literal(ids[i]),literal(uris[i]),literal('Synthetic source '+i),'now()'].join(',')+'); insert into knowledge.source_rights values('+[literal(rightsIds[i]),literal(ids[i]),literal('CC0 fixture'),literal('Synthetic proof'),'true',literal('Fixture credit '+i),literal('global'),"now()+interval '1 day'"].join(',')+');','ske_ingest');
 run("insert into knowledge.source_assessments(rights_id,reliability,licence_class,origin_group,asset_scope,terms_uri,proof_hash,acquisition_allowed,adaptation_allowed,redistribution_allowed,third_party_cleared,attribution_checked,disposition,review_until) values ("+[literal(rightsIds[i]),"'primary'","'cc0'",literal('origin-'+i),"'synthetic asset'","'https://example.invalid/terms'",literal(proof),'true','true','true','true','true',"'approved'","now()+interval '12 hours'"].join(',')+');','ske_rights');
}
const rights=new Map([[rightsIds[0],{synthetic:true,assetUri:uris[0],disposition:'approved',withdrawn:false,territory:'global',reliability:'primary',licenceClass:'cc0',commercial:true,acquisition:true,adaptation:true,redistribution:true,thirdPartyCleared:true,attributionChecked:true,attribution:'Fixture credit 0',proofHash:proof,validUntil:2000,reviewUntil:2000}]]);
function stage(name){
 const key='science:'+name+':en-AU:global:general';
 const a=createAcquisitionEngine({rights,fixtures:new Map([[uris[0],{synthetic:true,extracted:['Fictional notes'],understanding:'Synthetic comprehension',draft:{summary:'Synthetic summary '+name,claims:[{proposition:'First assertion '+name,locator:'fixture:original-1',uncertainty:'Synthetic only'},{proposition:'Second assertion '+name,locator:'fixture:original-2',uncertainty:'Synthetic only'}]}}]]),clock:()=>1000});
 const j=a.run(a.submit({assetUri:uris[0],conceptKey:name,dataClass:'synthetic-public',domain:'science',idempotencyKey:name,locale:'en-AU',paidBudget:0,rightsId:rightsIds[0]}).id);
 if(j.state!=='staged')throw Error('actual acquisition failed');
 const q=row('select row_to_json(j) from knowledge.submit_acquisition('+[literal('review-'+name),literal(key),literal(ids[0]),literal(rightsIds[0]),0].join(',')+') j;','ske_queue');
 const leased=row('select row_to_json(j) from knowledge.claim_acquisition(1,60) j;','ske_queue');
 if(leased.id!==q.id)throw Error('unexpected lease');
 const stored=row('select row_to_json(j) from knowledge.complete_acquisition('+[literal(q.id),literal(leased.lease_token),literal(JSON.stringify(a.getCandidate(j.candidateKey)))+'::jsonb'].join(',')+') j;','ske_queue');
 if(stored.state!=='staged')throw Error('durable stage failed');return stored.candidate_id;
}
const executor=(role,actor)=>async(sql,params)=>{
 const command=sql.replace(/\$(\d+)/g,(_,n)=>literal(params[Number(n)-1]));
 const s=run(command+';',role,actor);return {rows:s?s.split('\n').map(line=>({result:JSON.parse(line)})):[]};
};
// SQL scalar functions return raw text in psql; JSON wrap at the test bridge only.
const bridge=(role,actor)=>async(sql,params)=>{
 const s=sql.replace(/\$(\d+)/g,(_,n)=>literal(params[Number(n)-1]));
 const command='select row_to_json(q) from ('+s+') q;';
 const out=run(command,role,actor);return {rows:out?out.split('\n').map(JSON.parse):[]};
};
const make=()=>createDurableVerificationAdapter({ingestQuery:bridge('ske_ingest',author),reviewQuery:bridge('ske_review',reviewer)});

const adapter=make();
const opts={decision:'approve',reason:'Independent graph fixture review',summarySupported:true,atomicClaims:true};
async function approved(name){
 const v=await adapter.promote(stage(name));
 await adapter.append(v,0,rightsIds[1],'fixture:support-1');
 await adapter.append(v,1,rightsIds[1],'fixture:support-2');
 const a=await adapter.review(v,opts);
 if(a.result.disposition!=='approved')throw Error('fixture review failed');
 return {version:v,hash:a.result.content_hash,canonicalKey:'science:'+name+':en-AU:global:general'};
}


const a=await approved('executor-a'),b=await approved('executor-b');
const keys=generateKeyPairSync('ed25519'),key2=generateKeyPairSync('ed25519'),badKey=generateKeyPairSync('ed25519');
const trustMap=new Map();const trust=id=>trustMap.get(id);
const from=Date.now()-1000,keyUntil=Date.now()+1800000;
function register(id,g,pair,expiry=keyUntil){
 run("insert into knowledge.reviewer_keys(key_id,reviewer,generation,fingerprint,valid_from_ms,valid_until_ms) values("+[literal(id),literal(reviewer),g,literal(reviewerFingerprint(pair.publicKey)),from,expiry].join(',')+");",'ske_graph_admin');
 for(const x of trustMap.values())x.currentGeneration=g;
 trustMap.set(id,{synthetic:true,reviewer,generation:g,currentGeneration:g,active:true,revoked:false,publicKey:pair.publicKey,validFrom:from,validUntil:expiry});
}
register('executor-reviewer-1',1,keys);
const reviewQuery=bridge('ske_review',reviewer),seal=createSignedReviewAdapter({reviewQuery,trust});
const signedA=await seal.seal(a.version,'executor-reviewer-1',keys.privateKey);
const signedB=await seal.seal(b.version,'executor-reviewer-1',keys.privateKey);
check(signedA.body.author!==signedA.body.reviewer,'independent reviewer bound to SQL identity');
check((await seal.seal(a.version,'executor-reviewer-1',keys.privateKey)).signature===signedA.signature,'immutable seal replay');

const actor='ske_exec_fixture_doom';
run('create role '+actor+' nologin; grant ske_graph,ske_doom_store to '+actor+';');
const until=Date.now()+300000;
run("insert into knowledge.graph_app_grants(app,generation,principal,active,valid_until_ms) values('doom',9,"+literal(actor)+",true,"+until+");",'ske_graph_admin');
const pa=run('select knowledge.pin_revision('+["'doom'",9,literal(a.version),until].join(',')+');','ske_review',reviewer);
const pb=run('select knowledge.pin_revision('+["'doom'",9,literal(b.version),until].join(',')+');','ske_review',reviewer);
run('select knowledge.review_edge('+["'doom'",9,literal(pa),literal(pb),"'related'","'Editorial association'",until].join(',')+');','ske_review',reviewer);
const transfer=generateKeyPairSync('ed25519'),signing=generateKeyPairSync('ed25519'),caller=generateKeyPairSync('ed25519'),attacker=generateKeyPairSync('ed25519');
const nonce=()=>randomBytes(32).toString('hex');
const rawQuery=bridge('ske_graph',actor),query=createScopedGatewayExecutor({query:rawQuery,app:'doom',generation:9});
const graph=createDurableGraphAdapter({query,app:'doom',generation:9,includeProvenance:true,reviewerTrust:trust,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const service=createDurableRevocationService({query,graph,app:'doom',generation:9,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const shineId='11111111-1111-4111-8111-111111111111',sessionId='22222222-2222-4222-8222-222222222222',credentialId='33333333-3333-4333-8333-333333333333';
const principal={synthetic:true,active:true,app:'doom',appId:'shine.doom',shineId,sessionId,credentialId,generation:9,keyId:'caller-fixture',validUntil:until,publicKey:caller.publicKey};
const auth={syntheticTransport:'trusted-fixture'};
const scopes=['get','search','traverse','revocations','ack'].map(x=>({scope:'knowledge.'+x+'.v1',purpose:'knowledge.public-learning',resourceCategory:'knowledge.synthetic-public'}));
let flags={},audits=[],dispatches=0;
const adapters={
 verifyAppCaller:async({authContext})=>authContext===auth&&!flags.appDenied?{appId:flags.wrongApp?'shine.ai':'shine.doom',credentialId}:null,
 verifyIdentity:async({authContext})=>authContext===auth&&!flags.identityDenied?{shineId,sessionId:flags.wrongSession?'99999999-9999-4999-8999-999999999999':sessionId}:null,
 getAppManifest:async()=>flags.manifestDenied?null:{appId:'shine.doom',foundation:{requestedScopes:flags.scopeDenied?[]:scopes}},
 getVaultResource:async()=>({resourceId:'44444444-4444-4444-8444-444444444444',category:'knowledge.synthetic-public',ownerShineId:flags.foreignResource?'55555555-5555-4555-8555-555555555555':shineId}),
 getEffectiveGrants:async({scope,purpose})=>flags.noGrant?[]:[{grantId:'66666666-6666-4666-8666-666666666666',ownerShineId:shineId,appId:'shine.doom',scope,purpose,resourceSelector:{resourceCategory:'knowledge.synthetic-public'},status:flags.revoked?'revoked':'active',expiresAt:new Date(flags.expiredGrant?Date.now()-1:until).toISOString()}],
 evaluateDependencyAdmission:async()=>({admissionState:flags.degraded?'admit-degraded':flags.outage?'unavailable':'admit',reasonCode:'synthetic-fixture'}),
 evaluateDefence:async()=>({decision:flags.veto?'deny':'allow',evidenceRef:'defence://synthetic-fixture'}),
 writeAuditEvent:async e=>{if(flags.auditFail||flags.lateAudit&&dispatches>flags.lateAudit)throw Error('audit unavailable');audits.push(e);return true}
};
const resolvePrincipal=async()=>({...principal,active:!flags.inactive,generation:flags.oldGeneration?8:9});
const resolveCapability=async({appId,operation,purpose,audience,generation})=>({synthetic:true,active:!flags.capabilityDenied,appId,operation,scope:operation,purpose,audience,generation,validUntil:until});
const resolveService=async()=>({retrieve:async(...args)=>{dispatches++;const r=await service.retrieve(...args);if(flags.revokeDuring)flags.revoked=true;return r},page:async p=>{dispatches++;return service.page(p)},ack:async p=>{dispatches++;return service.ack(p)}});
const makeGateway=()=>createSkeGateway({adapters,resolvePrincipal,resolveCapability,consumeNonce:createGatewayNonceConsumer({query}),resolveService});
const base={scope:'public',synthetic:true,modelBudget:0,embeddingBudget:0,context:{locale:'en-AU',jurisdiction:'global',units:'metric',audience:'public',profile:'general'},maxContextBytes:16384,policyGeneration:9};
const exactQ={...base,canonicalKey:a.canonicalKey,revisionId:persistentRevisionId(a.version,a.hash),contentHash:a.hash};
const signed=(operation='get',payload=exactQ,patch={},key=caller.privateKey)=>{
 const now=Date.now();return signSyntheticGatewayRequest({contract:'ske-gateway-synthetic-v1',app:'doom',generation:9,operation,purpose:'knowledge.public-learning',audience:'foundation.ske',sessionId,keyId:'caller-fixture',nonce:nonce(),issuedAt:now,expiresAt:now+30000,payload,...patch},key);
};
const request=(envelope=signed(),authContext=auth,gateway=makeGateway())=>gateway({envelope,authContext});

const transport={retrieve:(op,q)=>request(signed(op,q)),page:q=>request(signed('revocations',q)),ack:q=>request(signed('ack',q))};
const store=()=>createDoomSnapshotStore({query:bridge('ske_doom_store',actor),generation:9});
let offset=0;
const makeConsumer=(svc=transport,st=store())=>createDurableDoomConsumer({store:st,service:svc,generation:9,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},clock:()=>Date.now()+offset,reviewerTrust:trust,existingCards:[{id:'standalone-fixture'}]});
const q2={...exactQ,canonicalKey:b.canonicalKey,revisionId:persistentRevisionId(b.version,b.hash),contentHash:b.hash};



const queueActor='ske_exec_fixture_queue',adminActor='ske_exec_fixture_admin',revokeActor='ske_exec_fixture_revoke',outside='ske_exec_fixture_outside';
run('create role '+queueActor+' nologin; create role '+adminActor+' nologin; create role '+revokeActor+' nologin; create role '+outside+' nologin; grant ske_queue to '+queueActor+'; grant ske_graph_admin to '+adminActor+'; grant ske_revoke to '+revokeActor+';');
const people={ske_queue:queueActor,ske_ingest:author,ske_review:reviewer,ske_graph_admin:adminActor,ske_revoke:revokeActor,ske_graph:actor,ske_doom_store:actor};
const grantMap=new Map();
const purpose='knowledge.synthetic-operation';
for(const spec of executorContracts){
 const dbPrincipal=people[spec.role];
 const id=run("insert into knowledge.executor_grants(principal,executor_role,shine_id,session_id,credential_id,app_id,generation,operation,valid_until_ms) values("+[literal(dbPrincipal),literal(spec.role),literal(shineId),literal(sessionId),literal(credentialId),"'shine.doom'",1,literal(spec.operation),until].join(',')+") returning id;",'ske_graph_admin');
 grantMap.set(spec.operation,{id,principal:dbPrincipal,role:spec.role,operation:spec.operation,shineId,sessionId,credentialId,appId:'shine.doom',active:true,generation:1,validUntil:until});
}
const execScopes=executorContracts.map(s=>({scope:'knowledge.executor.'+s.operation+'.v1',purpose,resourceCategory:'knowledge.synthetic-public'}));
const execAdapters={...adapters,getAppManifest:async()=>flags.manifestDenied?null:{appId:'shine.doom',foundation:{requestedScopes:execScopes}}};
let queryCalls=0,failOutcome=false;
function makeExec(role,{dbActor=people[role],principalOverride={},grantOverride=null}={}){
 const q=bridge(role,dbActor);
 return createTrustedExecutor({role,principal:{dbPrincipal:people[role],shineId,sessionId,credentialId,appId:'shine.doom',app:'doom',generation:9,queuePrincipal:queueActor,...principalOverride},authContext:auth,adapters:execAdapters,resolveGrant:async({operation})=>grantOverride??grantMap.get(operation),reviewerTrust:trust,transferTrust:p=>verifySyntheticTransfer(p,{app:'doom',generation:9,keyId:'transfer-fixture'},transfer.publicKey)!==null,query:async(sql,args)=>{queryCalls++;if(failOutcome&&sql.includes('finish_executor')&&args[1]==='completed')throw Error('audit unavailable');return q(sql,args)}});
}
const call=(ex,op,args)=>ex(executorContracts.find(s=>s.operation===op).sql,args);
const ex=makeExec('ske_review');
check((await call(ex,'review.status',[a.version])).rows[0].result==='synthetic-approved','actual reviewer status through admitted executor');
check((await call(ex,'review.seal',[a.version,'executor-reviewer-1',JSON.stringify(signedA)])).rows[0].result===true,'valid signed reviewer receipt through executor');
const forged=signIndividualReview(signedA.body,badKey.privateKey);
let beforeCalls=queryCalls;
await denied(()=>call(ex,'review.seal',[a.version,'executor-reviewer-1',JSON.stringify(forged)]),'forged receipt denied before SQL');
check(queryCalls===beforeCalls,'forgery makes no database call');
await denied(()=>ex('select * from knowledge.reviewer_keys',[]),'arbitrary SQL denied');
await denied(()=>call(ex,'key.issue',['bad',reviewer,2,'a'.repeat(64),from,keyUntil]),'cross-role operation denied');
await denied(()=>call(makeExec('ske_graph'),'graph.bundle',['shine-ai',9,null,false,20,null,false]),'cross-app graph denied');
await denied(()=>call(makeExec('ske_doom_store'),'snapshot.load',[8]),'wrong store generation denied');
await denied(()=>call(makeExec('ske_review',{dbActor:author}),'review.status',[a.version]),'database session cannot impersonate reviewer');
await denied(()=>call(makeExec('ske_review',{principalOverride:{sessionId:'99999999-9999-4999-8999-999999999999'}}),'review.status',[a.version]),'transport session spoof denied');
await denied(()=>call(makeExec('ske_review',{grantOverride:{...grantMap.get('review.status'),generation:2}}),'review.status',[a.version]),'wrong database grant generation denied');
flags={veto:true};beforeCalls=queryCalls;await denied(()=>call(ex,'review.status',[a.version]),'Defence veto prevents executor dispatch');check(queryCalls===beforeCalls,'Defence veto makes no database call');flags={};
flags={auditFail:true};await denied(()=>call(ex,'review.status',[a.version]),'Foundation audit unavailable fails closed');flags={};
failOutcome=true;await denied(()=>call(ex,'review.status',[a.version]),'durable outcome failure withholds result');failOutcome=false;
const queue=makeExec('ske_queue'),acq=createDurableAcquisitionAdapter({query:queue});
await denied(()=>call(queue,'acquisition.submit',['paid-job','science:executor-paid:en-AU:global:general',ids[0],rightsIds[0],1]),'nonzero budget denied');
const j=await acq.submit({idempotencyKey:'executor-queued',canonicalKey:'science:executor-queued:en-AU:global:general',sourceId:ids[0],rightsId:rightsIds[0]});
check(j.state==='queued'&&j.principal===queueActor,'bound acquisition queue principal');
const [lease]=await acq.claim();check(lease.id===j.id,'bound queue lease');
check((await acq.fail(lease,false)).state==='quarantined','fixed queue failure operation');
const ingest=makeExec('ske_ingest');
const corr=createCorrectionIntakeAdapter({ingestQuery:ingest,queueQuery:queue});
const correctionId=await corr.request({predecessorId:a.version,sourceId:ids[0],rightsId:rightsIds[0],expectedHash:'e'.repeat(64),queuePrincipal:queueActor,reason:'Synthetic executor correction'});
check((await corr.submit({intentId:correctionId,idempotencyKey:'executor-correction'})).correction_id===correctionId,'correction intent and queue through separate executors');
const admin=makeExec('ske_graph_admin'),rev=makeExec('ske_revoke');
const extraKey=generateKeyPairSync('ed25519');
check((await call(admin,'key.issue',['executor-extra',author,1,reviewerFingerprint(extraKey.publicKey),from,keyUntil])).rows[0].result==='executor-extra','key administrator fixed operation');
check((await call(rev,'key.withdraw',['executor-extra','Synthetic withdrawal'])).rows[0].result===true,'separate revoke executor');
const graphExec=makeExec('ske_graph');
const scopedGraph=createDurableGraphAdapter({query:graphExec,app:'doom',generation:9,includeProvenance:true,reviewerTrust:trust,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const scopedService=createDurableRevocationService({query:graphExec,graph:scopedGraph,app:'doom',generation:9,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const durableStore=createDoomSnapshotStore({query:makeExec('ske_doom_store'),generation:9});
const consumer=createDurableDoomConsumer({store:durableStore,service:scopedService,generation:9,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},reviewerTrust:trust,clock:Date.now,existingCards:[{id:'standalone-fixture'}]});
check((await consumer.importOne(exactQ)).state==='staged'&&(await consumer.preview()).length===1,'actual graph revocation and snapshot operations through constrained executors');
const saved=(await durableStore.load()).snapshots[0],s=JSON.parse(saved.snapshot_json);s.reviewerReceipt.signature='0'.repeat(128);
await denied(()=>durableStore.stage(s),'forged snapshot receipt denied before write');
await denied(()=>run('select * from knowledge.signed_reviewer_receipts;','ske_review',outside),'external principal cannot assume trusted role');
await denied(()=>run('insert into knowledge.executor_admissions(request_id,grant_id,operation,argument_hash,foundation_trace) values(gen_random_uuid(),'+literal(grantMap.get('review.status').id)+",'review.status',repeat('a',64),gen_random_uuid());",'anon'),'anonymous direct admission DML denied');
await denied(()=>run("update knowledge.executor_admissions set argument_hash=repeat('b',64);",'ske_review',reviewer),'admission evidence immutable');
const records=Number(run('select count(*) from knowledge.executor_admissions;')),outcomes=Number(run('select count(*) from knowledge.executor_outcomes;'));
check(records>20&&outcomes===records,'durable admission/outcome evidence survives independent connection');
const g=grantMap.get('review.status');
run("insert into knowledge.executor_grant_revocations(grant_id,reason) values("+literal(g.id)+",'Synthetic access withdrawal');",'ske_revoke');
await denied(()=>call(ex,'review.status',[a.version]),'revoked database grant denied despite stale resolver');
check(consumer.standalone()[0].id==='standalone-fixture','standalone preserved');
check(run("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='knowledge' and c.relname in ('executor_grants','executor_grant_revocations','executor_admissions','executor_outcomes') and c.relrowsecurity and c.relforcerowsecurity;")==='4','four executor tables forced RLS');
console.log('SKE-TGS-003 GO 03 executor: '+count+' cases PASS');
