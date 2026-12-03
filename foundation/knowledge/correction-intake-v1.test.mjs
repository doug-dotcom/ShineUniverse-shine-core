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
const author='ske_corr_fixture_author',reviewer='ske_corr_fixture_reviewer';
run('create role '+author+' nologin; create role '+reviewer+' nologin; grant ske_ingest,ske_review to '+author+'; grant ske_review to '+reviewer+';');
const ids=['00000000-0000-4000-8000-000000000701','00000000-0000-4000-8000-000000000702'];
const rightsIds=['00000000-0000-4000-8000-000000000711','00000000-0000-4000-8000-000000000712'];
const uris=['https://example.invalid/correction-original','https://example.invalid/correction-support'];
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


const a=await approved('correction-a'),b=await approved('correction-b');
const actor='ske_corr_fixture_doom';
run('create role '+actor+' nologin; grant ske_graph,ske_doom_store to '+actor+';');
const until=Date.now()+300000;
run("insert into knowledge.graph_app_grants(app,generation,principal,active,valid_until_ms) values('doom',7,"+literal(actor)+",true,"+until+");",'ske_graph_admin');
const pa=run('select knowledge.pin_revision('+["'doom'",7,literal(a.version),until].join(',')+');','ske_review',reviewer);
const pb=run('select knowledge.pin_revision('+["'doom'",7,literal(b.version),until].join(',')+');','ske_review',reviewer);
run('select knowledge.review_edge('+["'doom'",7,literal(pa),literal(pb),"'related'","'Editorial association'",until].join(',')+');','ske_review',reviewer);
const transfer=generateKeyPairSync('ed25519'),signing=generateKeyPairSync('ed25519'),caller=generateKeyPairSync('ed25519'),attacker=generateKeyPairSync('ed25519');
const nonce=()=>randomBytes(32).toString('hex');
const rawQuery=bridge('ske_graph',actor),query=createScopedGatewayExecutor({query:rawQuery,app:'doom',generation:7});
const graph=createDurableGraphAdapter({query,app:'doom',generation:7,includeProvenance:true,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const service=createDurableRevocationService({query,graph,app:'doom',generation:7,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const shineId='11111111-1111-4111-8111-111111111111',sessionId='22222222-2222-4222-8222-222222222222',credentialId='33333333-3333-4333-8333-333333333333';
const principal={synthetic:true,active:true,app:'doom',appId:'shine.doom',shineId,sessionId,credentialId,generation:7,keyId:'caller-fixture',validUntil:until,publicKey:caller.publicKey};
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
const resolvePrincipal=async()=>({...principal,active:!flags.inactive,generation:flags.oldGeneration?6:7});
const resolveCapability=async({appId,operation,purpose,audience,generation})=>({synthetic:true,active:!flags.capabilityDenied,appId,operation,scope:operation,purpose,audience,generation,validUntil:until});
const resolveService=async()=>({retrieve:async(...args)=>{dispatches++;const r=await service.retrieve(...args);if(flags.revokeDuring)flags.revoked=true;return r},page:async p=>{dispatches++;return service.page(p)},ack:async p=>{dispatches++;return service.ack(p)}});
const makeGateway=()=>createSkeGateway({adapters,resolvePrincipal,resolveCapability,consumeNonce:createGatewayNonceConsumer({query}),resolveService});
const base={scope:'public',synthetic:true,modelBudget:0,embeddingBudget:0,context:{locale:'en-AU',jurisdiction:'global',units:'metric',audience:'public',profile:'general'},maxContextBytes:16384,policyGeneration:7};
const exactQ={...base,canonicalKey:a.canonicalKey,revisionId:persistentRevisionId(a.version,a.hash),contentHash:a.hash};
const signed=(operation='get',payload=exactQ,patch={},key=caller.privateKey)=>{
 const now=Date.now();return signSyntheticGatewayRequest({contract:'ske-gateway-synthetic-v1',app:'doom',generation:7,operation,purpose:'knowledge.public-learning',audience:'foundation.ske',sessionId,keyId:'caller-fixture',nonce:nonce(),issuedAt:now,expiresAt:now+30000,payload,...patch},key);
};
const request=(envelope=signed(),authContext=auth,gateway=makeGateway())=>gateway({envelope,authContext});

const transport={retrieve:(op,q)=>request(signed(op,q)),page:q=>request(signed('revocations',q)),ack:q=>request(signed('ack',q))};
const store=()=>createDoomSnapshotStore({query:bridge('ske_doom_store',actor),generation:7});
let offset=0;
const makeConsumer=(svc=transport,st=store())=>createDurableDoomConsumer({store:st,service:svc,generation:7,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},clock:()=>Date.now()+offset,existingCards:[{id:'standalone-fixture'}]});
const q2={...exactQ,canonicalKey:b.canonicalKey,revisionId:persistentRevisionId(b.version,b.hash),contentHash:b.hash};

const first=makeConsumer();
check((await first.importOne(exactQ)).state==='staged','original approved snapshot persisted');
check((await first.preview()).length===1,'original visible under fresh checkpoint');
function correctedPayload(suffix){
 const a=createAcquisitionEngine({rights,fixtures:new Map([[uris[0],{synthetic:true,extracted:['Corrected fictional notes'],understanding:'Synthetic corrected comprehension',draft:{summary:'Corrected synthetic summary '+suffix,claims:[{proposition:'Corrected assertion '+suffix,locator:'fixture:correction',uncertainty:'Synthetic only'}]}}]]),clock:()=>1000});
 const j=a.run(a.submit({assetUri:uris[0],conceptKey:'correction-a',dataClass:'synthetic-public',domain:'science',idempotencyKey:'correction-fixture',locale:'en-AU',paidBudget:0,rightsId:rightsIds[0]}).id);
 if(j.state!=='staged')throw Error('actual acquisition failed');
 return a.getCandidate(j.candidateKey);
}
function hash(p){return createVerificationEngine({readStaged:()=>({jobState:'staged',author:'ske-synthetic-ingest',candidate:p}),rights:new Map(),evidence:new Map(),reviewers:new Map(),clock:()=>1000}).register('correction').contentHash}
const payload=correctedPayload('one'),digest=hash(payload);
const intent=(h=digest,prev=a.version,reason='Synthetic correction',who=author)=>run('select knowledge.request_correction('+[literal(prev),literal(ids[0]),literal(rightsIds[0]),literal(h),"'postgres'",literal(reason)].join(',')+');','ske_ingest',who);
const correction=createCorrectionIntakeAdapter({ingestQuery:bridge('ske_ingest',author),queueQuery:bridge('ske_queue',null)});
const id=await correction.request({predecessorId:a.version,sourceId:ids[0],rightsId:rightsIds[0],expectedHash:digest,queuePrincipal:'postgres',reason:'Synthetic correction'});
check(id===intent(),'parameterised correction adapter binds exact intent');
check(intent()===id,'exact correction intent retry idempotent');
await denied(()=>intent(digest,a.version,'Changed reason'),'altered intent replay denied');
await denied(()=>intent(a.hash),'unchanged canonical content denied');
await denied(()=>run('select knowledge.request_correction('+[literal(a.version),literal(ids[0]),literal(rightsIds[0]),literal(digest),"'postgres'","'Unauthorized'"].join(',')+');','ske_review',reviewer),'review role cannot create correction intent');
const submit=(i,k,budget=0)=>row('select row_to_json(j) from knowledge.submit_correction('+[literal(i),literal(k),budget].join(',')+') j;','ske_queue');
await denied(()=>submit(id,'paid-correction',1),'paid correction denied');
const j=await correction.submit({intentId:id,idempotencyKey:'correction-job'});
check(submit(id,'correction-job').id===j.id,'correction queue retry idempotent');
await denied(()=>submit(id,'changed-job'),'same intent with different job key denied');
const lease=()=>row('select row_to_json(j) from knowledge.claim_acquisition(1,60) j;','ske_queue');
const finish=(j,p)=>row('select row_to_json(x) from knowledge.complete_acquisition('+[literal(j.id),literal(j.lease_token),literal(JSON.stringify(p))+'::jsonb'].join(',')+') x;','ske_queue');
const l=lease();check(l.id===j.id&&l.correction_id===id,'leased job retains correction binding');
await denied(()=>finish({...l,lease_token:'00000000-0000-4000-8000-000000000799'},payload),'wrong correction lease denied');
const staged=finish(l,payload);
check(staged.state==='staged'&&staged.correction_id===id,'same-key corrected candidate staged separately');
check(await adapter.status(a.version)==='synthetic-approved','staging alone does not invalidate original approval');
const ordinary=row('select row_to_json(j) from knowledge.submit_acquisition('+[literal('ordinary-changed'),literal(a.canonicalKey),literal(ids[0]),literal(rightsIds[0]),0].join(',')+') j;','ske_queue');
const ol=lease();check(ol.id===ordinary.id&&finish(ol,correctedPayload('ordinary')).state==='quarantined','ordinary same-key change remains quarantined');
await denied(()=>adapter.promote(staged.candidate_id),'correction cannot promote without exact predecessor');
await denied(()=>adapter.promote(staged.candidate_id,b.version),'wrong predecessor denied');
const rivalPayload=correctedPayload('rival'),rivalIntent=intent(hash(rivalPayload)),rival=submit(rivalIntent,'rival-correction'),rl=lease();
check(rl.id===rival.id,'competing correction candidate leased');
const rivalCandidate=finish(rl,rivalPayload);
check(rivalCandidate.state==='staged','competing correction candidate staged without changing history');
const corrected=await adapter.promote(staged.candidate_id,a.version);
await denied(()=>adapter.promote(rivalCandidate.candidate_id,a.version),'stale competing correction cannot supersede new head');
check(await make().promote(staged.candidate_id,a.version)===corrected,'correction promotion durable replay');
check(await adapter.status(a.version)==='superseded'&&await adapter.status(corrected)==='proposed','promotion supersedes old approval but new remains proposed');
check((await first.sync()).state==='synced'&&(await first.preview()).length===0,'signed supersession revokes original snapshot');
await denied(()=>intent(hash(correctedPayload('stale'))),'stale predecessor correction intent denied');
const newq={...exactQ,revisionId:persistentRevisionId(corrected,digest),contentHash:digest};
check((await first.importOne(newq,{previousRevision:exactQ.revisionId})).state==='held','unreviewed correction cannot import');
await adapter.append(corrected,0,rightsIds[1],'fixture:corrected-support');
const accepted=await adapter.review(corrected,{...opts,reason:'Independent corrected synthetic review'});
check(accepted.result.disposition==='approved'&&accepted.result.content_hash===digest,'fresh corroboration and independent reapproval');
run('select knowledge.pin_revision('+["'doom'",7,literal(corrected),until].join(',')+');','ske_review',reviewer);
const refreshed=makeConsumer();
check((await refreshed.importOne(newq)).state==='held','new approval still requires explicit predecessor at consumer');
check((await refreshed.importOne(newq,{previousRevision:exactQ.revisionId})).state==='staged','positive corrected revision replacement end-to-end');
const visible=await refreshed.preview();
check(visible.length===1&&validCard(visible[0])&&visible[0].body===payload.summary&&visible[0].sourceNote.includes('Fixture credit 1'),'new card only with complete attribution');
check((await store().load()).snapshots.length===2,'old and new immutable snapshots retained');
check((await makeConsumer().preview()).length===0,'restart does not trust old checkpoint');
const restart=makeConsumer();check((await restart.sync()).state==='synced'&&(await restart.preview())[0].body===payload.summary,'restart recovers only corrected head');
const secondIntent=run('select knowledge.request_correction('+[literal(corrected),literal(ids[0]),literal(rightsIds[0]),literal(hash(correctedPayload('two'))),"'postgres'","'Another synthetic correction'"].join(',')+');','ske_ingest',author);
const sj=submit(secondIntent,'second-correction'),sl=lease();check(sl.id===sj.id&&finish(sl,correctedPayload('wrong')).state==='quarantined','correction payload not matching authorised hash quarantined');
check(await adapter.status(corrected)==='synthetic-approved','failed correction preserves current approval');
await denied(()=>run('update knowledge.correction_intents set reason=\'changed\';','ske_ingest',author),'immutable correction intent');
await denied(()=>run('select * from knowledge.correction_intents;','anon'),'anonymous correction denial');
check(run("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='knowledge' and c.relname='correction_intents' and c.relrowsecurity and c.relforcerowsecurity;")==='1','correction table forced RLS');
check(restart.standalone()[0].id==='standalone-fixture','standalone preserved');
console.log('SKE-TGS-003 GO 01 corrections: '+count+' cases PASS');
