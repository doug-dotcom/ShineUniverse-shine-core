import {createDurableRevocationService,createRevocationGuard} from './durable-revocation-v1.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createSkeGateway,createScopedGatewayExecutor,createGatewayNonceConsumer,signSyntheticGatewayRequest} from './ske-gateway-v1.mjs';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {verifySyntheticTransfer} from './transfer-integrity-v1.mjs';
import {createDurableGraphAdapter,persistentRevisionId} from './durable-graph-v1.mjs';
import {execFileSync} from 'node:child_process';
import {createDurableVerificationAdapter} from './durable-verification-v1.mjs';
import {createAcquisitionEngine} from './acquisition-v1.mjs';
import {canonicalDigest} from './verification-v1.mjs';
if(process.env.SKE_DISPOSABLE_POSTGRES!=='1'||process.env.PGHOST!=='localhost'||process.env.PGDATABASE!=='postgres'||process.env.PGUSER!=='postgres')throw Error('disposable PostgreSQL required');
const args=['-X','-qAt','-v','ON_ERROR_STOP=1'];
const literal=x=>x===null?'null':typeof x==='number'||typeof x==='boolean'?String(x):"'"+String(x).replaceAll("'","''")+"'";
const run=(sql,role='postgres',actor=null)=>execFileSync('psql',args,{input:(actor?'set session authorization '+actor+';\n':'')+'set role '+role+';\n'+sql,encoding:'utf8',timeout:15000,maxBuffer:1024*1024,stdio:['pipe','pipe','pipe']}).trim();
const row=(sql,role,actor)=>JSON.parse(run(sql,role,actor));
let count=0;const check=(b,name)=>{if(!b)throw Error(name);count++;console.log('PASS '+name)};
const denied=async(f,name)=>{let ok=false;try{await f()}catch(e){ok=true}check(ok,name)};
const author='ske_gw_fixture_author',reviewer='ske_gw_fixture_reviewer';
run('create role '+author+' nologin; create role '+reviewer+' nologin; grant ske_ingest,ske_review to '+author+'; grant ske_review to '+reviewer+';');
const ids=['00000000-0000-4000-8000-000000000501','00000000-0000-4000-8000-000000000502'];
const rightsIds=['00000000-0000-4000-8000-000000000511','00000000-0000-4000-8000-000000000512'];
const uris=['https://example.invalid/gw-original','https://example.invalid/gw-support'];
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


const a=await approved('gateway-a'),b=await approved('gateway-b');
const actor='ske_gw_fixture_doom';
run('create role '+actor+' nologin; grant ske_graph to '+actor+';');
const until=Date.now()+300000;
run("insert into knowledge.graph_app_grants(app,generation,principal,active,valid_until_ms) values('doom',5,"+literal(actor)+",true,"+until+");",'ske_graph_admin');
const pa=run('select knowledge.pin_revision('+["'doom'",5,literal(a.version),until].join(',')+');','ske_review',reviewer);
const pb=run('select knowledge.pin_revision('+["'doom'",5,literal(b.version),until].join(',')+');','ske_review',reviewer);
run('select knowledge.review_edge('+["'doom'",5,literal(pa),literal(pb),"'related'","'Editorial association'",until].join(',')+');','ske_review',reviewer);
const transfer=generateKeyPairSync('ed25519'),signing=generateKeyPairSync('ed25519'),caller=generateKeyPairSync('ed25519'),attacker=generateKeyPairSync('ed25519');
const nonce=()=>randomBytes(32).toString('hex');
const rawQuery=bridge('ske_graph',actor),query=createScopedGatewayExecutor({query:rawQuery,app:'doom',generation:5});
const graph=createDurableGraphAdapter({query,app:'doom',generation:5,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const service=createDurableRevocationService({query,graph,app:'doom',generation:5,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const shineId='11111111-1111-4111-8111-111111111111',sessionId='22222222-2222-4222-8222-222222222222',credentialId='33333333-3333-4333-8333-333333333333';
const principal={synthetic:true,active:true,app:'doom',appId:'shine.doom',shineId,sessionId,credentialId,generation:5,keyId:'caller-fixture',validUntil:until,publicKey:caller.publicKey};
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
const resolvePrincipal=async()=>({...principal,active:!flags.inactive,generation:flags.oldGeneration?4:5});
const resolveCapability=async({appId,operation,purpose,audience,generation})=>({synthetic:true,active:!flags.capabilityDenied,appId,operation,scope:operation,purpose,audience,generation,validUntil:until});
const resolveService=async()=>({retrieve:async(...args)=>{dispatches++;const r=await service.retrieve(...args);if(flags.revokeDuring)flags.revoked=true;return r},page:async p=>{dispatches++;return service.page(p)},ack:async p=>{dispatches++;return service.ack(p)}});
const makeGateway=()=>createSkeGateway({adapters,resolvePrincipal,resolveCapability,consumeNonce:createGatewayNonceConsumer({query}),resolveService});
const base={scope:'public',synthetic:true,modelBudget:0,embeddingBudget:0,context:{locale:'en-AU',jurisdiction:'global',units:'metric',audience:'public',profile:'general'},maxContextBytes:16384,policyGeneration:5};
const exactQ={...base,canonicalKey:a.canonicalKey,revisionId:persistentRevisionId(a.version,a.hash),contentHash:a.hash};
const signed=(operation='get',payload=exactQ,patch={},key=caller.privateKey)=>{
 const now=Date.now();return signSyntheticGatewayRequest({contract:'ske-gateway-synthetic-v1',app:'doom',generation:5,operation,purpose:'knowledge.public-learning',audience:'foundation.ske',sessionId,keyId:'caller-fixture',nonce:nonce(),issuedAt:now,expiresAt:now+30000,payload,...patch},key);
};
const request=(envelope=signed(),authContext=auth,gateway=makeGateway())=>gateway({envelope,authContext});
const hit=await request();
check(hit.state==='ok'&&verifySyntheticTransfer(hit.item,{app:'doom',generation:5,keyId:'transfer-fixture'},transfer.publicKey)!==null,'actual durable signed retrieval through Foundation gateway');
check(audits.length===2&&audits.every(e=>e.decision==='allow'&&e.shineId===shineId&&e.scope==='knowledge.get.v1'&&e.requestContext.ske.requestHash.length===64),'actual Foundation pre and post audit');
const n=signed();check((await request(n)).state==='ok'&&(await request(n)).state==='unavailable','persistent nonce replay across new gateway instances');
const concurrent=signed();const race=await Promise.all([request(concurrent),request(concurrent)]);check(race.filter(x=>x.state==='ok').length===1,'competing requests consume nonce once');
for(const [label,env,ctx] of [
 ['wrong signing key',signed('get',exactQ,{},attacker.privateKey),auth],
 ['changed signed payload',{...signed(),payload:{...exactQ,contentHash:'f'.repeat(64)}},auth],
 ['missing transport',signed(),{}],
 ['expired request',signed('get',exactQ,{issuedAt:Date.now()-5000,expiresAt:Date.now()-1}),auth],
 ['future issue time',signed('get',exactQ,{issuedAt:Date.now()+10000,expiresAt:Date.now()+20000}),auth],
 ['wrong purpose',signed('get',exactQ,{purpose:'private-research'}),auth],
 ['wrong audience',signed('get',exactQ,{audience:'other'}),auth],
 ['wrong session',signed('get',exactQ,{sessionId:'99999999-9999-4999-8999-999999999999'}),auth],
 ['wrong app',signed('get',exactQ,{app:'shine-ai'}),auth],
 ['body identity injection',signed('get',exactQ,{shineId}),auth],
 ['private context',signed('get',{...exactQ,scope:'private'}),auth],
 ['paid request',signed('get',{...exactQ,modelBudget:1}),auth],
 ['stale generation',signed('get',{...exactQ,policyGeneration:4},{generation:4}),auth],
 ['unregistered operation',signed('publish',exactQ),auth]
]){const d=dispatches;check((await request(env,ctx)).state==='unavailable'&&dispatches===d,label+' denied before dispatch')}
for(const flag of ['appDenied','wrongApp','identityDenied','wrongSession','inactive','oldGeneration','capabilityDenied','manifestDenied','scopeDenied','foreignResource','noGrant','revoked','expiredGrant','outage','degraded','veto','auditFail']){
 flags={[flag]:true};const d=dispatches;check((await request()).state==='unavailable'&&dispatches===d,flag+' denied before dispatch');
}flags={revokeDuring:true};check((await request()).state==='unavailable','grant revoked during execution suppresses result');flags={};
flags={lateAudit:dispatches};check((await request()).state==='unavailable','post-dispatch audit failure suppresses result');flags={};
const search=await request(signed('search',{...base,domain:'science',includeChildren:false,limit:20,cursor:null}));
check(search.state==='ok'&&search.items.length===2,'scoped search through gateway');
const traversal=await request(signed('traverse',{...exactQ,depth:2,limit:20}));
check(traversal.state==='ok'&&traversal.edges.length===1&&traversal.edges[0].factualProof===false,'scoped non-evidentiary graph through gateway');
const pg=await request(signed('revocations',{after:0,limit:20,nonce:nonce()}));check(pg.kind==='page'&&pg.payload.checkpointUntil!==null,'signed revocation page via gateway');
const ack=await request(signed('ack',{sequence:pg.payload.through,nonce:nonce()}));check(ack.kind==='ack'&&ack.payload.acknowledged===0,'signed acknowledgement via gateway');
const guard=createRevocationGuard({service:{retrieve:(op,q)=>request(signed(op,q)),page:q=>request(signed('revocations',q)),ack:q=>request(signed('ack',q))},generation:5,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},clock:Date.now,existingCards:[{id:'standalone-fixture'}]});
check((await guard.importOne(exactQ)).state==='staged','actual consumer accepts gateway transfer and checkpoint');
run("insert into knowledge.source_rights_withdrawals(rights_id,reason) values("+literal(rightsIds[1])+",'Synthetic gateway withdrawal');",'ske_rights');
check((await guard.sync()).state==='synced'&&guard.preview().length===0,'withdrawal propagates through authenticated candidate');
check(guard.standalone()[0].id==='standalone-fixture','standalone content survives');
await denied(()=>query('select * from knowledge.concept_versions',[]),'arbitrary SQL denied');
await denied(()=>query('select knowledge.revocation_page($1,$2,$3,$4) as result',['shine-ai',5,0,20]),'cross app executor denied');
await denied(()=>run('select * from knowledge.gateway_nonces;','anon'),'anonymous nonce store denied');
await denied(()=>run('select * from knowledge.gateway_nonces;','ske_queue'),'queue nonce store denied');
check(run("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='knowledge' and c.relname='gateway_nonces' and c.relrowsecurity and c.relforcerowsecurity;")==='1','nonce table forced RLS');
console.log('SKE-TGS-002 GO 07 gateway: '+count+' cases PASS');
