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
const author='ske_scale_fixture_author',reviewer='ske_scale_fixture_reviewer';
run('create role '+author+' nologin; create role '+reviewer+' nologin; grant ske_ingest,ske_review to '+author+'; grant ske_review to '+reviewer+';');
const ids=['00000000-0000-4000-8000-000000001001','00000000-0000-4000-8000-000000001002'];
const rightsIds=['00000000-0000-4000-8000-000000001011','00000000-0000-4000-8000-000000001012'];
const uris=['https://example.invalid/scale-original','https://example.invalid/scale-support'];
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


const a=await approved('scale-a'),b=await approved('scale-b');
const keys=generateKeyPairSync('ed25519'),key2=generateKeyPairSync('ed25519'),badKey=generateKeyPairSync('ed25519');
const trustMap=new Map();const trust=id=>trustMap.get(id);
const from=Date.now()-1000,keyUntil=Date.now()+1800000;
function register(id,g,pair,expiry=keyUntil){
 run("insert into knowledge.reviewer_keys(key_id,reviewer,generation,fingerprint,valid_from_ms,valid_until_ms) values("+[literal(id),literal(reviewer),g,literal(reviewerFingerprint(pair.publicKey)),from,expiry].join(',')+");",'ske_graph_admin');
 for(const x of trustMap.values())x.currentGeneration=g;
 trustMap.set(id,{synthetic:true,reviewer,generation:g,currentGeneration:g,active:true,revoked:false,publicKey:pair.publicKey,validFrom:from,validUntil:expiry});
}
register('scale-reviewer-1',1,keys);
const reviewQuery=bridge('ske_review',reviewer),seal=createSignedReviewAdapter({reviewQuery,trust});
const signedA=await seal.seal(a.version,'scale-reviewer-1',keys.privateKey);
const signedB=await seal.seal(b.version,'scale-reviewer-1',keys.privateKey);
check(signedA.body.author!==signedA.body.reviewer,'independent reviewer bound to SQL identity');
check((await seal.seal(a.version,'scale-reviewer-1',keys.privateKey)).signature===signedA.signature,'immutable seal replay');

const actor='ske_scale_fixture_doom';
run('create role '+actor+' nologin; grant ske_graph,ske_doom_store to '+actor+';');
const until=Date.now()+300000;
run("insert into knowledge.graph_app_grants(app,generation,principal,active,valid_until_ms) values('doom',10,"+literal(actor)+",true,"+until+");",'ske_graph_admin');
const pa=run('select knowledge.pin_revision('+["'doom'",10,literal(a.version),until].join(',')+');','ske_review',reviewer);
const pb=run('select knowledge.pin_revision('+["'doom'",10,literal(b.version),until].join(',')+');','ske_review',reviewer);
run('select knowledge.review_edge('+["'doom'",10,literal(pa),literal(pb),"'related'","'Editorial association'",until].join(',')+');','ske_review',reviewer);
const transfer=generateKeyPairSync('ed25519'),signing=generateKeyPairSync('ed25519'),caller=generateKeyPairSync('ed25519'),attacker=generateKeyPairSync('ed25519');
const nonce=()=>randomBytes(32).toString('hex');
const rawQuery=bridge('ske_graph',actor),query=createScopedGatewayExecutor({query:rawQuery,app:'doom',generation:10});
const graph=createDurableGraphAdapter({query,app:'doom',generation:10,includeProvenance:true,reviewerTrust:trust,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const service=createDurableRevocationService({query,graph,app:'doom',generation:10,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const shineId='11111111-1111-4111-8111-111111111111',sessionId='22222222-2222-4222-8222-222222222222',credentialId='33333333-3333-4333-8333-333333333333';
const principal={synthetic:true,active:true,app:'doom',appId:'shine.doom',shineId,sessionId,credentialId,generation:10,keyId:'caller-fixture',validUntil:until,publicKey:caller.publicKey};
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
const resolvePrincipal=async()=>({...principal,active:!flags.inactive,generation:flags.oldGeneration?9:10});
const resolveCapability=async({appId,operation,purpose,audience,generation})=>({synthetic:true,active:!flags.capabilityDenied,appId,operation,scope:operation,purpose,audience,generation,validUntil:until});
const resolveService=async()=>({retrieve:async(...args)=>{dispatches++;const r=await service.retrieve(...args);if(flags.revokeDuring)flags.revoked=true;return r},page:async p=>{dispatches++;return service.page(p)},ack:async p=>{dispatches++;return service.ack(p)}});
const makeGateway=()=>createSkeGateway({adapters,resolvePrincipal,resolveCapability,consumeNonce:createGatewayNonceConsumer({query}),resolveService});
const base={scope:'public',synthetic:true,modelBudget:0,embeddingBudget:0,context:{locale:'en-AU',jurisdiction:'global',units:'metric',audience:'public',profile:'general'},maxContextBytes:16384,policyGeneration:10};
const exactQ={...base,canonicalKey:a.canonicalKey,revisionId:persistentRevisionId(a.version,a.hash),contentHash:a.hash};
const signed=(operation='get',payload=exactQ,patch={},key=caller.privateKey)=>{
 const now=Date.now();return signSyntheticGatewayRequest({contract:'ske-gateway-synthetic-v1',app:'doom',generation:10,operation,purpose:'knowledge.public-learning',audience:'foundation.ske',sessionId,keyId:'caller-fixture',nonce:nonce(),issuedAt:now,expiresAt:now+30000,payload,...patch},key);
};
const request=(envelope=signed(),authContext=auth,gateway=makeGateway())=>gateway({envelope,authContext});

const transport={retrieve:(op,q)=>request(signed(op,q)),page:q=>request(signed('revocations',q)),ack:q=>request(signed('ack',q))};
const store=()=>createDoomSnapshotStore({query:bridge('ske_doom_store',actor),generation:10});
let offset=0;
const makeConsumer=(svc=transport,st=store())=>createDurableDoomConsumer({store:st,service:svc,generation:10,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},clock:()=>Date.now()+offset,reviewerTrust:trust,existingCards:[{id:'standalone-fixture'}]});
const q2={...exactQ,canonicalKey:b.canonicalKey,revisionId:persistentRevisionId(b.version,b.hash),contentHash:b.hash};



const queueActor='ske_scale_fixture_queue',adminActor='ske_scale_fixture_admin',revokeActor='ske_scale_fixture_revoke',outside='ske_scale_fixture_outside';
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
 return createTrustedExecutor({role,principal:{dbPrincipal:people[role],shineId,sessionId,credentialId,appId:'shine.doom',app:'doom',generation:10,queuePrincipal:queueActor,...principalOverride},authContext:auth,adapters:execAdapters,resolveGrant:async({operation})=>grantOverride??grantMap.get(operation),reviewerTrust:trust,transferTrust:p=>verifySyntheticTransfer(p,{app:'doom',generation:10,keyId:'transfer-fixture'},transfer.publicKey)!==null,query:async(sql,args)=>{queryCalls++;if(failOutcome&&sql.includes('finish_executor')&&args[1]==='completed')throw Error('audit unavailable');return q(sql,args)}});
}
const call=(ex,op,args)=>ex(executorContracts.find(s=>s.operation===op).sql,args);

const graphExec=makeExec('ske_graph');
const scopedGraph=createDurableGraphAdapter({query:graphExec,app:'doom',generation:10,includeProvenance:true,reviewerTrust:trust,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const scopedService=createDurableRevocationService({query:graphExec,graph:scopedGraph,app:'doom',generation:10,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const durableStore=createDoomSnapshotStore({query:makeExec('ske_doom_store'),generation:10});
const consumer=createDurableDoomConsumer({store:durableStore,service:scopedService,generation:10,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},reviewerTrust:trust,clock:Date.now,existingCards:[{id:'standalone-fixture'}]});
check((await consumer.importOne(exactQ)).state==='staged'&&(await consumer.preview()).length===1,'signed real revision imported through constrained executors');
const feedKeys=generateKeyPairSync('ed25519'),cursorTrust={keyId:'scale-feed-fixture',publicKey:feedKeys.publicKey};
let timeOffset=0;
const makeFeed=()=>createScalableRevocationFeed({query:graphExec,app:'doom',generation:10,issuer:{keyId:cursorTrust.keyId,privateKey:feedKeys.privateKey},cursorTrust,clock:()=>Date.now()+timeOffset});
const feed=makeFeed();
async function page(after=0,limit=20,cursor=null,f=feed){
 const n=nonce(),r=await f.page({after,limit,nonce:n,cursor});
 const b=verifyScalablePage(r,{app:'doom',generation:10,after,limit,nonce:n,cursor,trust:cursorTrust,clock:()=>Date.now()+timeOffset});
 if(!b)throw Error('invalid page: '+JSON.stringify(r));return b;
}
const initial=await page();
check(initial.page.head===0&&!initial.page.pending&&initial.page.checkpointUntil!==null,'initial complete checkpoint');
check(run("begin isolation level repeatable read; select knowledge.revocation_page_v2('doom',10,0,20,null) is null; rollback;",'ske_graph',actor)==='t','repeatable-read snapshot cannot certify fresh checkpoint');
const pins=[pa,pb],concepts=[a,b];
for(const name of ['scale-c','scale-d']){
 const x=await approved(name);await seal.seal(x.version,'scale-reviewer-1',keys.privateKey);
 const pin=run('select knowledge.pin_revision('+["'doom'",10,literal(x.version),until].join(',')+');','ske_review',reviewer);pins.push(pin);concepts.push(x);
}
for(const x of concepts.slice(1)){
 const q={...exactQ,canonicalKey:x.canonicalKey,revisionId:persistentRevisionId(x.version,x.hash),contentHash:x.hash};
 check((await scopedService.retrieve('get',q)).state==='ok','actual signed exposure '+x.canonicalKey);
}
const edges=[];
for(let i=0;i<pins.length;i++)for(let j=0;j<pins.length;j++)if(i!==j)for(const kind of ['related','analogy']){
 if(i===0&&j===1&&kind==='related')continue;
 const e=run('select knowledge.review_edge('+["'doom'",10,literal(pins[i]),literal(pins[j]),literal(kind),"'Bounded fanout fixture'",until].join(',')+');','ske_review',reviewer);edges.push(e);
}
const oldEdge=row("select row_to_json(e) from knowledge.reviewed_edges e where app='doom' and generation=10 and from_pin="+literal(pa)+" and to_pin="+literal(pb)+" and edge_type='related';",'ske_review',reviewer);
edges.push(oldEdge.id);
for(const id of edges){
 const h=run('select edge_hash from knowledge.reviewed_edges where id='+literal(id)+';','ske_review',reviewer);
 if((await call(graphExec,'revocation.expose',['doom',10,'edge',h])).rows[0].result!==true)throw Error('exposure registration failed');
}
check(edges.length===24,'24 reviewed relationship exposures registered for bounded fanout');
const pending=await page();
check(pending.page.pending&&pending.page.checkpointUntil===null,'no checkpoint until bounded eligibility scan completes');
const resumed=await page(0,20,null,makeFeed());
check(!resumed.page.pending&&resumed.page.checkpointUntil!==null,'scan cursor survives fresh feed instance');
check(run("select checked_epoch>=0 and scan_epoch is null from knowledge.revocation_scan_state where app='doom' and generation=10;",'ske_graph',actor)==='t','persistent scan watermark advanced');
await denied(()=>run("select kind,subject from knowledge.revocation_outbox;",'ske_graph',actor),'raw outbox subjects remain inaccessible');
await denied(()=>run("select * from knowledge.revocation_archive;",'anon'),'anonymous archive denied');
// Two actual independent mutation transactions, with lock ordering observed.
const asyncRun=promisify(execFile);
const tx1="set role ske_revoke; begin; insert into knowledge.edge_withdrawals(edge_id,reason) values("+literal(edges[0])+",'Synthetic edge withdrawal'); select pg_sleep(0.6); commit;";
const tx2="set role ske_revoke; begin; insert into knowledge.edge_withdrawals(edge_id,reason) values("+literal(edges[1])+",'Synthetic edge withdrawal'); commit;";
const before=Number(run('select coalesce(max(sequence),0) from knowledge.revocation_outbox;'));
await Promise.all([tx1,tx2].map(sql=>asyncRun('psql',[...args,'-c',sql],{encoding:'utf8',timeout:15000,maxBuffer:1024*1024})));
check(Number(run("select count(*) from knowledge.revocation_outbox where sequence>"+before+" and kind='edge';"))===2,'concurrent mutation events committed to journal');
run("insert into knowledge.reviewer_key_revocations(key_id,reason) values('scale-reviewer-1','Synthetic key withdrawal');",'ske_revoke');
trustMap.get('scale-reviewer-1').revoked=true;
check(run("select count(*) from knowledge.revocation_outbox where kind='reviewer-key' and subject='scale-reviewer-1';")==='2','key issuance and withdrawal journaled');
const firstPage=await page(0,5);
check(firstPage.page.events.length===5&&firstPage.page.pending&&firstPage.page.checkpointUntil===null,'bounded fanout does not certify incomplete work');
check(firstPage.nextCursor!==null,'signed pagination cursor issued');
const c=firstPage.nextCursor,n=nonce();
check((await feed.page({after:firstPage.page.through+1,limit:5,nonce:n,cursor:c})).state==='unavailable','cursor cannot skip sequence');
check((await feed.page({after:firstPage.page.through,limit:5,nonce:n,cursor:{...c,body:{...c.body,ceiling:c.body.ceiling+1}}})).state==='unavailable','tampered cursor denied');
check((await feed.page({after:firstPage.page.through,limit:5,nonce:n,cursor:{...c,signature:'0'.repeat(128)}})).state==='unavailable','forged cursor signature denied');
timeOffset=31000;check((await feed.page({after:firstPage.page.through,limit:5,nonce:n,cursor:c})).state==='unavailable','expired cursor denied');timeOffset=0;
check(verifyScalablePage({body:{...firstPage,nonce:n},signature:'0'.repeat(128)},{app:'doom',generation:10,after:0,limit:5,nonce:n,trust:cursorTrust})===null,'forged page denied');
check((await feed.page({after:9999,limit:5,nonce:n})).state==='unavailable','undelivered future sequence denied');
const foreignFeed=createScalableRevocationFeed({query:graphExec,app:'shine-ai',generation:10,issuer:{keyId:cursorTrust.keyId,privateKey:feedKeys.privateKey},cursorTrust});
check((await foreignFeed.page({after:firstPage.page.through,limit:5,nonce:n,cursor:c})).state==='unavailable','cross-app cursor rejected');
const secondPage=await page(firstPage.page.through,5,c,makeFeed());
check(secondPage.page.head===firstPage.page.head&&secondPage.page.currentHead>secondPage.page.head,'frozen cursor range survives new fanout');
const duplicate=await page(firstPage.page.through,5,c);
check(JSON.stringify(duplicate.page.events)===JSON.stringify(secondPage.page.events),'duplicate page stable after reconnect');
check(await feed.compact(20)===0,'unacknowledged delivery cannot compact');
const ack1=await scopedService.ack({sequence:secondPage.page.through,nonce:nonce()});
check(ack1.payload.acknowledged===secondPage.page.through,'monotonic ack persisted');
check((await scopedService.ack({sequence:secondPage.page.through,nonce:nonce()})).payload.acknowledged===secondPage.page.through,'duplicate ack idempotent');
const hotBefore=Number(run("select count(*) from knowledge.revocation_deliveries where app='doom' and generation=10;"));
run("begin; select knowledge.compact_revocations('doom',10,4); rollback;",'ske_graph',actor);
check(Number(run("select count(*) from knowledge.revocation_deliveries where app='doom' and generation=10;"))===hotBefore,'interrupted compaction rolls back atomically');
check(await feed.compact(4)===4,'acknowledged history compacted into immutable archive');
const replay=await page(0,5);
check(JSON.stringify(replay.page.events)===JSON.stringify(firstPage.page.events),'replay spans archive and hot rows without loss');
await denied(()=>run("delete from knowledge.revocation_deliveries where app='doom' and generation=10 and sequence="+(secondPage.page.through+1)+";",'ske_graph',actor),'unarchived hot deletion denied');
await denied(()=>run("delete from knowledge.revocation_archive where app='doom' and generation=10;",'ske_graph',actor),'archive deletion denied');
let current=0,cursor=null,events=[],last=null;
for(let i=0;i<12;i++){
 const p=await page(current,5,cursor,makeFeed());events.push(...p.page.events);current=p.page.through;cursor=p.nextCursor;last=p.page;
 if(!cursor&&p.page.checkpointUntil!==null)break;
}
check(events.length===28&&events.every((e,i)=>e.sequence===i+1),'all 28 scoped invalidations delivered once in sequence');
check(last.checkpointUntil!==null&&!last.pending&&last.through===last.currentHead,'fresh checkpoint only after current backlog drained');
const endAck=await scopedService.ack({sequence:current,nonce:nonce()});
check(endAck.payload.acknowledged===28,'final acknowledgement complete');
check(await feed.compact(100)===24,'remaining acknowledged hot rows archived');
check(await feed.compact(100)===0,'compaction idempotent');
check((await scopedService.ack({sequence:2,nonce:nonce()})).payload.acknowledged===28,'older acknowledgement cannot regress');
const fresh=makeConsumer(scopedService,durableStore);
check((await fresh.sync()).state==='synced'&&(await fresh.preview()).length===0,'existing Doom consumer recovers all archived withdrawals');
check(fresh.standalone()[0].id==='standalone-fixture','standalone preserved');
check(run("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='knowledge' and c.relname in ('revocation_scan_state','revocation_archive') and c.relrowsecurity and c.relforcerowsecurity;")==='2','both new tables forced RLS');
console.log('SKE-TGS-003 GO 04 scalable revocation: '+count+' cases PASS');
