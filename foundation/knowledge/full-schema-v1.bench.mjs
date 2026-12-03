import {performance} from 'node:perf_hooks';
import {createRecoveryAuthority,createAnchoredDoomConsumer,recoveryManifest,verifyRecoveryAnchor} from './durable-recovery-v1.mjs';
import {createScalableRevocationFeed,verifyScalablePage} from './scalable-revocation-v2.mjs';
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
if(process.env.GITHUB_ACTIONS!=='true')throw Error('disposable CI only');
if(process.env.SKE_DISPOSABLE_POSTGRES!=='1'||process.env.PGHOST!=='localhost'||process.env.PGDATABASE!=='postgres'||process.env.PGUSER!=='postgres')throw Error('disposable PostgreSQL required');
const args=['-X','-qAt','-v','ON_ERROR_STOP=1'];
const literal=x=>x===null?'null':typeof x==='number'||typeof x==='boolean'?String(x):"'"+String(x).replaceAll("'","''")+"'";
const run=(sql,role='postgres',actor=null)=>execFileSync('psql',args,{input:(actor?'set session authorization '+actor+';\n':'')+'set role '+role+';\n'+sql,encoding:'utf8',timeout:15000,maxBuffer:1024*1024,stdio:['pipe','pipe','pipe']}).trim();
const row=(sql,role,actor)=>JSON.parse(run(sql,role,actor));
let count=0;const check=(b,name)=>{if(!b)throw Error(name);count++;console.log('PASS '+name)};
const denied=async(f,name)=>{let ok=false;try{await f()}catch(e){ok=true}check(ok,name)};
const free=()=>Number(execFileSync('df',['-Pk','.'],{encoding:'utf8'}).trim().split('\n').at(-1).trim().split(/\s+/)[3])*1024;
const minFree=4*1024**3,cap=128*1024**2,walCap=256*1024**2,started=performance.now();
const stats=xs=>{const a=[...xs].sort((x,y)=>x-y);return {samples:a.length,p50Ms:a[Math.ceil(a.length*.5)-1],p95Ms:a[Math.ceil(a.length*.95)-1],maxMs:a.at(-1)}};
function sizes(){return row("select jsonb_build_object('dbBytes',pg_database_size(current_database()),'walLsn',pg_current_wal_insert_lsn()::text,'relations',(select jsonb_object_agg(c.relname,jsonb_build_object('total',pg_total_relation_size(c.oid),'indexes',pg_indexes_size(c.oid),'heap',pg_relation_size(c.oid),'logged',c.relpersistence='p')) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='knowledge' and c.relkind='r'));")}
const baseline=sizes();
const out={contract:'ske-full-schema-benchmark-v1',fixture:'actual-logged-synthetic-reviewed-pipeline',baselineDbBytes:baseline.dbBytes,baselineWalLsn:baseline.walLsn,stages:[],stopReason:null,guard:{maxRecords:16,dbGrowthBytes:cap,walBytes:walCap,minRunnerFreeBytes:minFree,admissionWallMs:105000},environment:row("select json_build_object('postgres',current_setting('server_version'),'sharedBuffers',current_setting('shared_buffers'),'maxConnections',current_setting('max_connections'));")};
if(!Number.isFinite(free())||free()<minFree){out.stopReason='runner-free-space';console.log('SKE_FULL_BENCH_RESULT '+JSON.stringify(out));process.exit(0)}
const author='ske_fullbench_fixture_author',reviewer='ske_fullbench_fixture_reviewer';
run('create role '+author+' nologin; create role '+reviewer+' nologin; grant ske_ingest,ske_review to '+author+'; grant ske_review to '+reviewer+';');
const ids=['00000000-0000-4000-8000-000000001201','00000000-0000-4000-8000-000000001202'];
const rightsIds=['00000000-0000-4000-8000-000000001211','00000000-0000-4000-8000-000000001212'];
const uris=['https://example.invalid/fullbench-original','https://example.invalid/fullbench-support'];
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
// Disposable fixture only: fixed SQL contracts through independent psql processes.
const asyncRun=promisify(execFile);
const bridge=(role,actor)=>async(sql,params)=>{
 const s=sql.replace(/\$(\d+)/g,(_,n)=>literal(params[Number(n)-1]));
 const command=(actor?'set session authorization '+actor+'; ':'')+'set role '+role+"; set statement_timeout='15s'; set lock_timeout='5s'; select row_to_json(q) from ("+s+") q;";
 const r=await asyncRun('psql',[...args,'-c',command],{encoding:'utf8',timeout:20000,maxBuffer:8*1024*1024});
 return {rows:r.stdout.trim()?r.stdout.trim().split('\n').map(JSON.parse):[]};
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


const a=await approved('fullbench-a'),b=await approved('fullbench-b');
const keys=generateKeyPairSync('ed25519'),key2=generateKeyPairSync('ed25519'),badKey=generateKeyPairSync('ed25519');
const trustMap=new Map();const trust=id=>trustMap.get(id);
const from=Date.now()-1000,keyUntil=Date.now()+1800000;
function register(id,g,pair,expiry=keyUntil){
 run("insert into knowledge.reviewer_keys(key_id,reviewer,generation,fingerprint,valid_from_ms,valid_until_ms) values("+[literal(id),literal(reviewer),g,literal(reviewerFingerprint(pair.publicKey)),from,expiry].join(',')+");",'ske_graph_admin');
 for(const x of trustMap.values())x.currentGeneration=g;
 trustMap.set(id,{synthetic:true,reviewer,generation:g,currentGeneration:g,active:true,revoked:false,publicKey:pair.publicKey,validFrom:from,validUntil:expiry});
}
register('fullbench-reviewer-1',1,keys);
const reviewQuery=bridge('ske_review',reviewer),seal=createSignedReviewAdapter({reviewQuery,trust});
const signedA=await seal.seal(a.version,'fullbench-reviewer-1',keys.privateKey);
const signedB=await seal.seal(b.version,'fullbench-reviewer-1',keys.privateKey);
check(signedA.body.author!==signedA.body.reviewer,'independent reviewer bound to SQL identity');
check((await seal.seal(a.version,'fullbench-reviewer-1',keys.privateKey)).signature===signedA.signature,'immutable seal replay');

const actor='ske_fullbench_fixture_doom';
run('create role '+actor+' nologin; grant ske_graph,ske_doom_store to '+actor+';');
const until=Date.now()+300000;
run("insert into knowledge.graph_app_grants(app,generation,principal,active,valid_until_ms) values('doom',12,"+literal(actor)+",true,"+until+");",'ske_graph_admin');
const pa=run('select knowledge.pin_revision('+["'doom'",12,literal(a.version),until].join(',')+');','ske_review',reviewer);
const pb=run('select knowledge.pin_revision('+["'doom'",12,literal(b.version),until].join(',')+');','ske_review',reviewer);
run('select knowledge.review_edge('+["'doom'",12,literal(pa),literal(pb),"'related'","'Editorial association'",until].join(',')+');','ske_review',reviewer);
const transfer=generateKeyPairSync('ed25519'),signing=generateKeyPairSync('ed25519'),caller=generateKeyPairSync('ed25519'),attacker=generateKeyPairSync('ed25519');
const nonce=()=>randomBytes(32).toString('hex');
const rawQuery=bridge('ske_graph',actor),query=createScopedGatewayExecutor({query:rawQuery,app:'doom',generation:12});
const graph=createDurableGraphAdapter({query,app:'doom',generation:12,includeProvenance:true,reviewerTrust:trust,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const service=createDurableRevocationService({query,graph,app:'doom',generation:12,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const shineId='11111111-1111-4111-8111-111111111111',sessionId='22222222-2222-4222-8222-222222222222',credentialId='33333333-3333-4333-8333-333333333333';
const principal={synthetic:true,active:true,app:'doom',appId:'shine.doom',shineId,sessionId,credentialId,generation:12,keyId:'caller-fixture',validUntil:until,publicKey:caller.publicKey};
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
const resolvePrincipal=async()=>({...principal,active:!flags.inactive,generation:flags.oldGeneration?11:12});
const resolveCapability=async({appId,operation,purpose,audience,generation})=>({synthetic:true,active:!flags.capabilityDenied,appId,operation,scope:operation,purpose,audience,generation,validUntil:until});
const resolveService=async()=>({retrieve:async(...args)=>{dispatches++;const r=await service.retrieve(...args);if(flags.revokeDuring)flags.revoked=true;return r},page:async p=>{dispatches++;return service.page(p)},ack:async p=>{dispatches++;return service.ack(p)}});
const makeGateway=()=>createSkeGateway({adapters,resolvePrincipal,resolveCapability,consumeNonce:createGatewayNonceConsumer({query}),resolveService});
const base={scope:'public',synthetic:true,modelBudget:0,embeddingBudget:0,context:{locale:'en-AU',jurisdiction:'global',units:'metric',audience:'public',profile:'general'},maxContextBytes:16384,policyGeneration:12};
const exactQ={...base,canonicalKey:a.canonicalKey,revisionId:persistentRevisionId(a.version,a.hash),contentHash:a.hash};
const signed=(operation='get',payload=exactQ,patch={},key=caller.privateKey)=>{
 const now=Date.now();return signSyntheticGatewayRequest({contract:'ske-gateway-synthetic-v1',app:'doom',generation:12,operation,purpose:'knowledge.public-learning',audience:'foundation.ske',sessionId,keyId:'caller-fixture',nonce:nonce(),issuedAt:now,expiresAt:now+30000,payload,...patch},key);
};
const request=(envelope=signed(),authContext=auth,gateway=makeGateway())=>gateway({envelope,authContext});

const transport={retrieve:(op,q)=>request(signed(op,q)),page:q=>request(signed('revocations',q)),ack:q=>request(signed('ack',q))};
const store=()=>createDoomSnapshotStore({query:bridge('ske_doom_store',actor),generation:12});
let offset=0;
const makeConsumer=(svc=transport,st=store())=>createDurableDoomConsumer({store:st,service:svc,generation:12,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},clock:()=>Date.now()+offset,reviewerTrust:trust,existingCards:[{id:'standalone-fixture'}]});
const q2={...exactQ,canonicalKey:b.canonicalKey,revisionId:persistentRevisionId(b.version,b.hash),contentHash:b.hash};



const queueActor='ske_fullbench_fixture_queue',adminActor='ske_fullbench_fixture_admin',revokeActor='ske_fullbench_fixture_revoke',outside='ske_fullbench_fixture_outside';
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
const recoveryKeys=generateKeyPairSync('ed25519'),recoveryTrust={keyId:'independent-recovery',publicKey:recoveryKeys.publicKey};
let queryCalls=0,failOutcome=false;
function makeExec(role,{dbActor=people[role],principalOverride={},grantOverride=null}={}){
 const q=bridge(role,dbActor);
 return createTrustedExecutor({role,principal:{dbPrincipal:people[role],shineId,sessionId,credentialId,appId:'shine.doom',app:'doom',generation:12,queuePrincipal:queueActor,...principalOverride},authContext:auth,adapters:execAdapters,resolveGrant:async({operation})=>grantOverride??grantMap.get(operation),reviewerTrust:trust,recoveryTrust,transferTrust:p=>verifySyntheticTransfer(p,{app:'doom',generation:12,keyId:'transfer-fixture'},transfer.publicKey)!==null,query:async(sql,args)=>{queryCalls++;if(failOutcome&&sql.includes('finish_executor')&&args[1]==='completed')throw Error('audit unavailable');return q(sql,args)}});
}
const call=(ex,op,args)=>ex(executorContracts.find(s=>s.operation===op).sql,args);

const graphExec=makeExec('ske_graph');
const scopedGraph=createDurableGraphAdapter({query:graphExec,app:'doom',generation:12,includeProvenance:true,reviewerTrust:trust,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const scopedService=createDurableRevocationService({query:graphExec,graph:scopedGraph,app:'doom',generation:12,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const durableStore=createDoomSnapshotStore({query:makeExec('ske_doom_store'),generation:12});
const consumer=createDurableDoomConsumer({store:durableStore,service:scopedService,generation:12,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},reviewerTrust:trust,clock:Date.now,existingCards:[{id:'standalone-fixture'}]});

const authority=()=>createRecoveryAuthority({query:graphExec,generation:12,principal:actor,issuer:{keyId:recoveryTrust.keyId,privateKey:recoveryKeys.privateKey},trust:recoveryTrust});
const freshCore=(st=durableStore,svc=scopedService)=>createDurableDoomConsumer({store:st,service:svc,generation:12,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},reviewerTrust:trust,clock:Date.now,existingCards:[{id:'standalone-fixture'}]});
const wrapped=(st=durableStore,svc=scopedService,authz=authority(),minimumSerial=0)=>createAnchoredDoomConsumer({consumer:freshCore(st,svc),store:st,authority:authz,generation:12,principal:actor,trust:recoveryTrust,minimumSerial});

const timed=async(fn,arr)=>{const t=performance.now(),r=await fn();arr.push(performance.now()-t);return r};
const counters={acquisition:[],promotion:[],corroboration:[],review:[],seal:[],pin:[],retrieval:[],snapshot:[],checkpoint:[],revocation:[],mixed:[]};
const queue=createDurableAcquisitionAdapter({query:makeExec('ske_queue')});
const fullReview=createDurableVerificationAdapter({ingestQuery:makeExec('ske_ingest'),reviewQuery:makeExec('ske_review')});
const fullSeal=createSignedReviewAdapter({reviewQuery:makeExec('ske_review'),trust});
const reviewerExec=makeExec('ske_review');
const active=wrapped();
const records=[];
const all=[a,b];
function candidate(name){
 const local=createAcquisitionEngine({rights,fixtures:new Map([[uris[0],{synthetic:true,extracted:['Fictional notes'],understanding:'Synthetic comprehension',draft:{summary:'Full-schema synthetic summary '+name,claims:[{proposition:'First full-schema assertion '+name,locator:'fixture:original-1',uncertainty:'Synthetic only'},{proposition:'Second full-schema assertion '+name,locator:'fixture:original-2',uncertainty:'Synthetic only'}]}}]]),clock:()=>1000});
 const j=local.run(local.submit({assetUri:uris[0],conceptKey:name,dataClass:'synthetic-public',domain:'science',idempotencyKey:name,locale:'en-AU',paidBudget:0,rightsId:rightsIds[0]}).id);
 if(j.state!=='staged')throw Error('actual acquisition failed');
 return local.getCandidate(j.candidateKey);
}
async function add(name){
 const k='science:'+name+':en-AU:global:general';
 const staged=await timed(async()=>{const p=candidate(name);const j=await queue.submit({idempotencyKey:'bench-'+name,canonicalKey:k,sourceId:ids[0],rightsId:rightsIds[0]});const [l]=await queue.claim();if(l.id!==j.id)throw Error('wrong lease');const r=await queue.complete(l,p);if(r.state!=='staged')throw Error('stage denied');return r},counters.acquisition);
 const v=await timed(()=>fullReview.promote(staged.candidate_id),counters.promotion);
 await timed(async()=>{await fullReview.append(v,0,rightsIds[1],'fixture:support-1');await fullReview.append(v,1,rightsIds[1],'fixture:support-2')},counters.corroboration);
 const r=await timed(()=>fullReview.review(v,opts),counters.review);
 if(r.result.disposition!=='approved')throw Error('review denied');
 await timed(()=>fullSeal.seal(v,'fullbench-reviewer-1',keys.privateKey),counters.seal);
 const pin=await timed(()=>call(reviewerExec,'pin.issue',['doom',12,v,until]),counters.pin);
 if(!pin.rows[0].result)throw Error('pin denied');
 return {version:v,hash:r.result.content_hash,canonicalKey:k};
}
function q(x){return {...exactQ,canonicalKey:x.canonicalKey,revisionId:persistentRevisionId(x.version,x.hash),contentHash:x.hash}}
function measure(){
 const now=sizes(),delta={};let total=0,indexes=0,heap=0;
 for(const [name,v] of Object.entries(now.relations)){const b=baseline.relations[name]??{total:0,indexes:0,heap:0};const d={total:v.total-b.total,indexes:v.indexes-b.indexes,heap:v.heap-b.heap};if(!v.logged)throw Error('unlogged fixture relation');if(d.total||d.indexes||d.heap)delta[name]=d;total+=d.total;indexes+=d.indexes;heap+=d.heap;}
 const walBytes=Number(run("select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),"+literal(baseline.walLsn)+");"));
 return {dbGrowthBytes:now.dbBytes-baseline.dbBytes,relationGrowthBytes:total,indexGrowthBytes:indexes,heapGrowthBytes:heap,walBytes,relations:delta};
}
function guard(){
 const m=measure(),elapsed=performance.now()-started;
 if(free()<minFree)return 'runner-free-space';
 if(elapsed>105000)return 'wall-budget';
 if(m.dbGrowthBytes>cap*.8||m.walBytes>walCap*.8)return 'storage-wal-budget';
 return null;
}
if((await timed(()=>active.sync(),counters.checkpoint)).state!=='synced')throw Error('bootstrap');
for(const target of [2,5,10,16]){
 if(guard()){out.stopReason=guard();break}
 const stageStart=performance.now();const priorRecords=records.length;
 for(let i=records.length;i<target;i++){
  if(guard()){out.stopReason=guard();break}
  const x=all[i]??await add('fullbench-'+i);all[i]=x;
  const hit=await timed(()=>scopedService.retrieve('get',q(x)),counters.retrieval);
  if(hit.state!=='ok'||!hit.reviewerReceipt||JSON.parse(hit.provenance).length!==4)throw Error('signed full retrieval');
  const r=await timed(()=>active.importOne(q(x)),counters.snapshot);
  if(r.state!=='staged')throw Error('snapshot failed '+JSON.stringify(r));
  records.push(x);
 }
 if(!records.length)break;
 if(records.length===priorRecords)break;
 const cards=await active.preview();if(cards.length!==records.length||!cards.every(validCard))throw Error('complete consumer inventory');
 // Actual concurrent psql processes via constrained executors, read/revocation/ack workload.
 const t=performance.now(),jobs=await Promise.all([scopedService.retrieve('get',q(records[0])),scopedService.retrieve('get',q(records.at(-1))),scopedService.page({after:0,limit:20,nonce:nonce()}),scopedService.ack({sequence:0,nonce:nonce()})]);
 counters.mixed.push(performance.now()-t);
 if(jobs[0].state!=='ok'||jobs[1].state!=='ok'||jobs[2].kind!=='page'||jobs[3].kind!=='ack')throw Error('mixed workload denied');
 if((await timed(()=>active.sync(),counters.checkpoint)).state!=='synced')throw Error('checkpoint');
 const storage=measure(),db=await durableStore.load();
 const measured={records:records.length,target,elapsedMs:performance.now()-stageStart,storage,rows:{claims:records.length*2,evidence:records.length*4,snapshots:db.snapshots.length,pages:db.pages.length,acks:db.acks.length},timings:Object.fromEntries(Object.entries(counters).filter(([,v])=>v.length).map(([k,v])=>[k,stats(v)]))};
 // Verify row counts rather than treating fixture design as actual inventory.
 const actual=row("select json_build_object('claims',(select count(*) from knowledge.claims c join knowledge.concept_versions v on v.id=c.version_id join knowledge.concepts x on x.id=v.concept_id where x.canonical_key like 'science:fullbench-%'),'evidence',(select count(*) from knowledge.evidence e join knowledge.claims c on c.id=e.claim_id join knowledge.concept_versions v on v.id=c.version_id join knowledge.concepts x on x.id=v.concept_id where x.canonical_key like 'science:fullbench-%'),'signedReceipts',(select count(*) from knowledge.signed_reviewer_receipts r join knowledge.concept_versions v on v.id=r.version_id join knowledge.concepts x on x.id=v.concept_id where x.canonical_key like 'science:fullbench-%'),'pins',(select count(*) from knowledge.reviewed_pins where app='doom' and generation=12));");
 if(actual.claims!==records.length*2||actual.evidence!==records.length*4||actual.signedReceipts!==records.length||actual.pins!==records.length)throw Error('full schema row counts');
 measured.rows={...measured.rows,...actual};out.stages.push(measured);
 console.log('SKE_FULL_BENCH_STAGE '+JSON.stringify(measured));
 if(out.stopReason||records.length<target)break;
}
if(records.length){
 const t=performance.now();
 run("insert into knowledge.source_rights_withdrawals(rights_id,reason) values("+literal(rightsIds[1])+",'Synthetic full benchmark withdrawal');",'ske_rights');
 const after=wrapped();
 let r=await after.sync();for(let i=0;i<3&&r.state!=='synced';i++)r=await after.sync();
 if(r.state!=='synced'||(await after.preview()).length!==0)throw Error('full benchmark withdrawal did not suppress');
 counters.revocation.push(performance.now()-t);
 const deliveries=Number(run("select count(*) from knowledge.revocation_deliveries where app='doom' and generation=12;"));
 if(deliveries!==records.length)throw Error('withdrawal count mismatch');
 out.revocation={records:deliveries,elapsedMs:counters.revocation[0],storage:measure(),standalone:after.standalone()[0].id==='standalone-fixture'};
}
out.stopReason??=records.length===16?'completed-targets':'resource-bound';
out.finalRecords=records.length;
console.log('SKE_FULL_BENCH_RESULT '+JSON.stringify(out));
