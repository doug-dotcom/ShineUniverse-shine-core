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
if(process.env.SKE_DISPOSABLE_POSTGRES!=='1'||process.env.PGHOST!=='localhost'||process.env.PGDATABASE!=='postgres'||process.env.PGUSER!=='postgres')throw Error('disposable PostgreSQL required');
const args=['-X','-qAt','-v','ON_ERROR_STOP=1'];
const literal=x=>x===null?'null':typeof x==='number'||typeof x==='boolean'?String(x):"'"+String(x).replaceAll("'","''")+"'";
const run=(sql,role='postgres',actor=null)=>execFileSync('psql',args,{input:(actor?'set session authorization '+actor+';\n':'')+'set role '+role+';\n'+sql,encoding:'utf8',timeout:15000,maxBuffer:1024*1024,stdio:['pipe','pipe','pipe']}).trim();
const row=(sql,role,actor)=>JSON.parse(run(sql,role,actor));
let count=0;const check=(b,name)=>{if(!b)throw Error(name);count++;console.log('PASS '+name)};
const denied=async(f,name)=>{let ok=false;try{await f()}catch(e){ok=true}check(ok,name)};
const author='ske_recover_fixture_author',reviewer='ske_recover_fixture_reviewer';
run('create role '+author+' nologin; create role '+reviewer+' nologin; grant ske_ingest,ske_review to '+author+'; grant ske_review to '+reviewer+';');
const ids=['00000000-0000-4000-8000-000000001101','00000000-0000-4000-8000-000000001102'];
const rightsIds=['00000000-0000-4000-8000-000000001111','00000000-0000-4000-8000-000000001112'];
const uris=['https://example.invalid/recovery-original','https://example.invalid/recovery-support'];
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


const a=await approved('recovery-a'),b=await approved('recovery-b');
const keys=generateKeyPairSync('ed25519'),key2=generateKeyPairSync('ed25519'),badKey=generateKeyPairSync('ed25519');
const trustMap=new Map();const trust=id=>trustMap.get(id);
const from=Date.now()-1000,keyUntil=Date.now()+1800000;
function register(id,g,pair,expiry=keyUntil){
 run("insert into knowledge.reviewer_keys(key_id,reviewer,generation,fingerprint,valid_from_ms,valid_until_ms) values("+[literal(id),literal(reviewer),g,literal(reviewerFingerprint(pair.publicKey)),from,expiry].join(',')+");",'ske_graph_admin');
 for(const x of trustMap.values())x.currentGeneration=g;
 trustMap.set(id,{synthetic:true,reviewer,generation:g,currentGeneration:g,active:true,revoked:false,publicKey:pair.publicKey,validFrom:from,validUntil:expiry});
}
register('recovery-reviewer-1',1,keys);
const reviewQuery=bridge('ske_review',reviewer),seal=createSignedReviewAdapter({reviewQuery,trust});
const signedA=await seal.seal(a.version,'recovery-reviewer-1',keys.privateKey);
const signedB=await seal.seal(b.version,'recovery-reviewer-1',keys.privateKey);
check(signedA.body.author!==signedA.body.reviewer,'independent reviewer bound to SQL identity');
check((await seal.seal(a.version,'recovery-reviewer-1',keys.privateKey)).signature===signedA.signature,'immutable seal replay');

const actor='ske_recover_fixture_doom';
run('create role '+actor+' nologin; grant ske_graph,ske_doom_store to '+actor+';');
const until=Date.now()+300000;
run("insert into knowledge.graph_app_grants(app,generation,principal,active,valid_until_ms) values('doom',11,"+literal(actor)+",true,"+until+");",'ske_graph_admin');
const pa=run('select knowledge.pin_revision('+["'doom'",11,literal(a.version),until].join(',')+');','ske_review',reviewer);
const pb=run('select knowledge.pin_revision('+["'doom'",11,literal(b.version),until].join(',')+');','ske_review',reviewer);
run('select knowledge.review_edge('+["'doom'",11,literal(pa),literal(pb),"'related'","'Editorial association'",until].join(',')+');','ske_review',reviewer);
const transfer=generateKeyPairSync('ed25519'),signing=generateKeyPairSync('ed25519'),caller=generateKeyPairSync('ed25519'),attacker=generateKeyPairSync('ed25519');
const nonce=()=>randomBytes(32).toString('hex');
const rawQuery=bridge('ske_graph',actor),query=createScopedGatewayExecutor({query:rawQuery,app:'doom',generation:11});
const graph=createDurableGraphAdapter({query,app:'doom',generation:11,includeProvenance:true,reviewerTrust:trust,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const service=createDurableRevocationService({query,graph,app:'doom',generation:11,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const shineId='11111111-1111-4111-8111-111111111111',sessionId='22222222-2222-4222-8222-222222222222',credentialId='33333333-3333-4333-8333-333333333333';
const principal={synthetic:true,active:true,app:'doom',appId:'shine.doom',shineId,sessionId,credentialId,generation:11,keyId:'caller-fixture',validUntil:until,publicKey:caller.publicKey};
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
const resolvePrincipal=async()=>({...principal,active:!flags.inactive,generation:flags.oldGeneration?10:11});
const resolveCapability=async({appId,operation,purpose,audience,generation})=>({synthetic:true,active:!flags.capabilityDenied,appId,operation,scope:operation,purpose,audience,generation,validUntil:until});
const resolveService=async()=>({retrieve:async(...args)=>{dispatches++;const r=await service.retrieve(...args);if(flags.revokeDuring)flags.revoked=true;return r},page:async p=>{dispatches++;return service.page(p)},ack:async p=>{dispatches++;return service.ack(p)}});
const makeGateway=()=>createSkeGateway({adapters,resolvePrincipal,resolveCapability,consumeNonce:createGatewayNonceConsumer({query}),resolveService});
const base={scope:'public',synthetic:true,modelBudget:0,embeddingBudget:0,context:{locale:'en-AU',jurisdiction:'global',units:'metric',audience:'public',profile:'general'},maxContextBytes:16384,policyGeneration:11};
const exactQ={...base,canonicalKey:a.canonicalKey,revisionId:persistentRevisionId(a.version,a.hash),contentHash:a.hash};
const signed=(operation='get',payload=exactQ,patch={},key=caller.privateKey)=>{
 const now=Date.now();return signSyntheticGatewayRequest({contract:'ske-gateway-synthetic-v1',app:'doom',generation:11,operation,purpose:'knowledge.public-learning',audience:'foundation.ske',sessionId,keyId:'caller-fixture',nonce:nonce(),issuedAt:now,expiresAt:now+30000,payload,...patch},key);
};
const request=(envelope=signed(),authContext=auth,gateway=makeGateway())=>gateway({envelope,authContext});

const transport={retrieve:(op,q)=>request(signed(op,q)),page:q=>request(signed('revocations',q)),ack:q=>request(signed('ack',q))};
const store=()=>createDoomSnapshotStore({query:bridge('ske_doom_store',actor),generation:11});
let offset=0;
const makeConsumer=(svc=transport,st=store())=>createDurableDoomConsumer({store:st,service:svc,generation:11,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},clock:()=>Date.now()+offset,reviewerTrust:trust,existingCards:[{id:'standalone-fixture'}]});
const q2={...exactQ,canonicalKey:b.canonicalKey,revisionId:persistentRevisionId(b.version,b.hash),contentHash:b.hash};



const queueActor='ske_recover_fixture_queue',adminActor='ske_recover_fixture_admin',revokeActor='ske_recover_fixture_revoke',outside='ske_recover_fixture_outside';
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
 return createTrustedExecutor({role,principal:{dbPrincipal:people[role],shineId,sessionId,credentialId,appId:'shine.doom',app:'doom',generation:11,queuePrincipal:queueActor,...principalOverride},authContext:auth,adapters:execAdapters,resolveGrant:async({operation})=>grantOverride??grantMap.get(operation),reviewerTrust:trust,recoveryTrust,transferTrust:p=>verifySyntheticTransfer(p,{app:'doom',generation:11,keyId:'transfer-fixture'},transfer.publicKey)!==null,query:async(sql,args)=>{queryCalls++;if(failOutcome&&sql.includes('finish_executor')&&args[1]==='completed')throw Error('audit unavailable');return q(sql,args)}});
}
const call=(ex,op,args)=>ex(executorContracts.find(s=>s.operation===op).sql,args);

const graphExec=makeExec('ske_graph');
const scopedGraph=createDurableGraphAdapter({query:graphExec,app:'doom',generation:11,includeProvenance:true,reviewerTrust:trust,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const scopedService=createDurableRevocationService({query:graphExec,graph:scopedGraph,app:'doom',generation:11,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const durableStore=createDoomSnapshotStore({query:makeExec('ske_doom_store'),generation:11});
const consumer=createDurableDoomConsumer({store:durableStore,service:scopedService,generation:11,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},reviewerTrust:trust,clock:Date.now,existingCards:[{id:'standalone-fixture'}]});

const authority=()=>createRecoveryAuthority({query:graphExec,generation:11,principal:actor,issuer:{keyId:recoveryTrust.keyId,privateKey:recoveryKeys.privateKey},trust:recoveryTrust});
const freshCore=(st=durableStore,svc=scopedService)=>createDurableDoomConsumer({store:st,service:svc,generation:11,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},reviewerTrust:trust,clock:Date.now,existingCards:[{id:'standalone-fixture'}]});
const wrapped=(st=durableStore,svc=scopedService,authz=authority(),minimumSerial=0)=>createAnchoredDoomConsumer({consumer:freshCore(st,svc),store:st,authority:authz,generation:11,principal:actor,trust:recoveryTrust,minimumSerial});
const n1=nonce(),h='a'.repeat(64);
check((await call(graphExec,'gateway.nonce',['doom',11,n1,h,Date.now()+1500])).rows[0].result===true,'fresh nonce consumed');
check((await call(graphExec,'gateway.nonce',['doom',11,n1,h,Date.now()+1000])).rows[0].result===false,'active nonce replay denied');
check((await call(graphExec,'gateway.nonce',['doom',11,nonce(),h,Date.now()-1])).rows[0].result===false,'expired request denied');
check((await call(graphExec,'nonce.archive',['doom',11,20])).rows[0].result===0,'live nonce cannot archive');
await denied(()=>run("delete from knowledge.gateway_nonces where app='doom' and generation=11 and nonce="+literal(n1)+";",'ske_graph',actor),'unarchived nonce deletion denied');
await new Promise(r=>setTimeout(r,1600));
run("begin; select knowledge.archive_nonces('doom',11,20); rollback;",'ske_graph',actor);
check(run("select count(*) from knowledge.gateway_nonces where app='doom' and generation=11 and nonce="+literal(n1)+";",'ske_graph',actor)==='1','nonce archive rollback retains active history');
check((await call(graphExec,'nonce.archive',['doom',11,20])).rows[0].result===1,'expired nonce archived');
check((await call(graphExec,'gateway.nonce',['doom',11,n1,h,Date.now()+30000])).rows[0].result===false,'archived nonce cannot be reissued');
await denied(()=>run("delete from knowledge.gateway_nonce_archive where app='doom' and generation=11;",'ske_graph',actor),'nonce tombstone deletion denied');
const w=wrapped();
check((await w.preview()).length===0,'restart starts held');
check((await w.sync()).state==='synced','empty store anchored and fresh sync recorded');
check((await w.importOne(exactQ)).state==='staged'&&(await w.preview()).length===1,'actual signed snapshot admitted with anchor');
const initial=await durableStore.load(),receipt=(await authority().read(nonce())).body.anchor;
const b0=verifyRecoveryAnchor(receipt,{generation:11,principal:actor,trust:recoveryTrust});
check(b0&&b0.serial>=2&&b0.manifest.snapshots.length===1,'independent anchor binds snapshot history');
const truncated={...durableStore,load:async()=>({...await durableStore.load(),snapshots:[]})};
check((await wrapped(truncated).sync()).state==='held','missing anchored snapshot denied');
const missingPage={...durableStore,load:async()=>{const d=await durableStore.load();return {...d,pages:d.pages.slice(0,-1),acks:d.acks.filter(a=>d.pages.slice(0,-1).some(p=>p.id===a.page_id))}}};
check((await wrapped(missingPage).sync()).state==='held','missing anchored page denied');
const missingAck={...durableStore,load:async()=>{const d=await durableStore.load();return {...d,acks:d.acks.slice(1)}}};
check((await wrapped(missingAck).sync()).state==='held','missing anchored acknowledgement denied');
const altered={...durableStore,load:async()=>{const d=await durableStore.load();d.pages[0].envelope.signature='0'.repeat(128);return d}};
check((await wrapped(altered).sync()).state==='held','altered anchored checkpoint denied');
const oldRead=await authority().read(nonce());
check((await wrapped(durableStore,scopedService,{...authority(),read:async()=>oldRead}).sync()).state==='held','replayed authority response denied by challenge');
check((await wrapped(durableStore,scopedService,authority(),b0.serial+100).sync()).state==='held','external minimum serial rejects stale authority');
const bad={...receipt,signature:'0'.repeat(128)};
await denied(()=>call(graphExec,'recovery.commit',['doom',11,JSON.stringify(bad)]),'forged anchor denied before SQL');
await denied(()=>authority().advance({serial:b0.serial,stateHash:b0.stateHash},{pages:[],acks:[],snapshots:[],through:0}),'anchor cannot decrease history');
const h0=recoveryManifest(initial,11,actor);
run("begin; select knowledge.compact_doom_history(11,100); rollback;",'ske_doom_store',actor);
check(JSON.stringify(recoveryManifest(await durableStore.load(),11,actor))===JSON.stringify(h0),'consumer compaction rollback preserves commitment');
const moved=(await call(makeExec('ske_doom_store'),'snapshot.compact',[11,100])).rows[0].result;
check(moved>0&&JSON.stringify(recoveryManifest(await durableStore.load(),11,actor))===JSON.stringify(h0),'acknowledged archive preserves exact logical history');
check((await w.preview()).length===1,'compaction does not change anchored content');
const competing1=wrapped(),competing2=wrapped();
const race=await Promise.all([competing1.sync(),competing2.sync()]);
check(race.some(x=>x.state==='synced')&&race.every(x=>['synced','held'].includes(x.state)),'competing processes converge or fail closed');
const restart=wrapped();check((await restart.sync()).state==='synced'&&(await restart.preview()).length===1,'fresh process recovers monotonic state');
const failAck={...scopedService,ack:async()=>({state:'unavailable'})};
check((await wrapped(durableStore,failAck).sync()).state==='held','interrupted acknowledgement held');
check((await wrapped().sync()).state==='synced','interrupted acknowledgement reconciled by full sync');
const lostStage={...durableStore,stage:async s=>{await durableStore.stage(s);throw Error('synthetic lost response')}};
const i=wrapped(lostStage);
check((await i.sync()).state==='synced','before interrupted import fresh anchor');
check((await i.importOne(q2)).state==='held','interrupted import result withheld');
const recovered=wrapped();
check((await recovered.sync()).state==='synced'&&(await recovered.preview()).length===2,'committed import reconciled after interrupted response');
const beforeWithdraw=(await authority().read(nonce())).body.anchor;
run("insert into knowledge.source_rights_withdrawals(rights_id,reason) values("+literal(rightsIds[1])+",'Synthetic recovery withdrawal');",'ske_rights');
const after=wrapped();check((await after.sync()).state==='synced'&&(await after.preview()).length===0,'source withdrawal suppressed after recovery');
check(verifyRecoveryAnchor((await authority().read(nonce())).body.anchor,{generation:11,principal:actor,trust:recoveryTrust}).through>beforeWithdraw.body.through,'monotonic revocation anchor advanced');
check(after.standalone()[0].id==='standalone-fixture','standalone preserved');
await denied(()=>run("select * from knowledge.doom_recovery_anchors;",'ske_doom_store',actor),'consumer role cannot read authority ledger directly');
await denied(()=>run("select * from knowledge.gateway_nonce_archive;",'anon'),'anonymous nonce archive denied');
check(run("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='knowledge' and c.relname in ('gateway_nonce_archive','doom_history_archive','doom_recovery_anchors') and c.relrowsecurity and c.relforcerowsecurity;")==='3','three new recovery tables forced RLS');
console.log('SKE-TGS-003 GO 05 recovery: '+count+' cases PASS');
