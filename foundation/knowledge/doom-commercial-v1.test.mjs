import {createDoomCommercialReview,commercialGates,signCommercialEvidence,commercialDigest,reviewRightsManifest} from './doom-commercial-v1.mjs';
import {createSupabaseRuntimeAdapters} from '../runtime/supabase-runtime-adapters-v1.mjs';
import {createExternalRecoveryFloor,createExternallyFencedAuthority} from './external-recovery-floor-v1.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createOfflineStagingGate,stagingGates,signStagingEvidence,evaluateStagingPrerequisites,evaluateStagingMonitoring} from './staging-readiness-v1.mjs';
import {createHash,randomUUID} from 'node:crypto';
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
const author='ske_commercial_fixture_author',reviewer='ske_commercial_fixture_reviewer';
run('create role '+author+' nologin; create role '+reviewer+' nologin; grant ske_ingest,ske_review to '+author+'; grant ske_review to '+reviewer+';');
const ids=['00000000-0000-4000-8000-000000001501','00000000-0000-4000-8000-000000001502'];
const rightsIds=['00000000-0000-4000-8000-000000001511','00000000-0000-4000-8000-000000001512'];
const uris=['https://example.invalid/commercial-original','https://example.invalid/commercial-support'];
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


const a=await approved('commercial-a'),b=await approved('commercial-b');
const keys=generateKeyPairSync('ed25519'),key2=generateKeyPairSync('ed25519'),badKey=generateKeyPairSync('ed25519');
const trustMap=new Map();const trust=id=>trustMap.get(id);
const from=Date.now()-1000,keyUntil=Date.now()+1800000;
function register(id,g,pair,expiry=keyUntil){
 run("insert into knowledge.reviewer_keys(key_id,reviewer,generation,fingerprint,valid_from_ms,valid_until_ms) values("+[literal(id),literal(reviewer),g,literal(reviewerFingerprint(pair.publicKey)),from,expiry].join(',')+");",'ske_graph_admin');
 for(const x of trustMap.values())x.currentGeneration=g;
 trustMap.set(id,{synthetic:true,reviewer,generation:g,currentGeneration:g,active:true,revoked:false,publicKey:pair.publicKey,validFrom:from,validUntil:expiry});
}
register('commercial-reviewer-1',1,keys);
const reviewQuery=bridge('ske_review',reviewer),seal=createSignedReviewAdapter({reviewQuery,trust});
const signedA=await seal.seal(a.version,'commercial-reviewer-1',keys.privateKey);
const signedB=await seal.seal(b.version,'commercial-reviewer-1',keys.privateKey);
check(signedA.body.author!==signedA.body.reviewer,'independent reviewer bound to SQL identity');
check((await seal.seal(a.version,'commercial-reviewer-1',keys.privateKey)).signature===signedA.signature,'immutable seal replay');

const actor='ske_commercial_fixture_doom';
run('create role '+actor+' nologin; grant ske_graph,ske_doom_store to '+actor+';');
const until=Date.now()+300000;
run("insert into knowledge.graph_app_grants(app,generation,principal,active,valid_until_ms) values('doom',15,"+literal(actor)+",true,"+until+");",'ske_graph_admin');
const pa=run('select knowledge.pin_revision('+["'doom'",15,literal(a.version),until].join(',')+');','ske_review',reviewer);
const pb=run('select knowledge.pin_revision('+["'doom'",15,literal(b.version),until].join(',')+');','ske_review',reviewer);
run('select knowledge.review_edge('+["'doom'",15,literal(pa),literal(pb),"'related'","'Editorial association'",until].join(',')+');','ske_review',reviewer);
const transfer=generateKeyPairSync('ed25519'),signing=generateKeyPairSync('ed25519'),caller=generateKeyPairSync('ed25519'),attacker=generateKeyPairSync('ed25519');
const nonce=()=>randomBytes(32).toString('hex');
const rawQuery=bridge('ske_graph',actor),query=createScopedGatewayExecutor({query:rawQuery,app:'doom',generation:15});
const graph=createDurableGraphAdapter({query,app:'doom',generation:15,includeProvenance:true,reviewerTrust:trust,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const service=createDurableRevocationService({query,graph,app:'doom',generation:15,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const shineId=randomUUID(),sessionId=randomUUID(),credentialId=randomUUID();
const principal={synthetic:true,active:true,app:'doom',appId:'shine.ske-commercial-fixture',shineId,sessionId,credentialId,generation:15,keyId:'caller-fixture',validUntil:until,publicKey:caller.publicKey};
const auth={syntheticTransport:'trusted-fixture'};
const scopes=['get','search','traverse','revocations','ack'].map(x=>({scope:'knowledge.'+x+'.v1',purpose:'knowledge.public-learning',resourceCategory:'knowledge.synthetic-public'}));
let flags={},audits=[],dispatches=0;
const adapters={
 verifyAppCaller:async({authContext})=>authContext===auth&&!flags.appDenied?{appId:flags.wrongApp?'shine.ai':'shine.ske-commercial-fixture',credentialId}:null,
 verifyIdentity:async({authContext})=>authContext===auth&&!flags.identityDenied?{shineId,sessionId:flags.wrongSession?'99999999-9999-4999-8999-999999999999':sessionId}:null,
 getAppManifest:async()=>flags.manifestDenied?null:{appId:'shine.ske-commercial-fixture',foundation:{requestedScopes:flags.scopeDenied?[]:scopes}},
 getVaultResource:async()=>({resourceId:'44444444-4444-4444-8444-444444444444',category:'knowledge.synthetic-public',ownerShineId:flags.foreignResource?'55555555-5555-4555-8555-555555555555':shineId}),
 getEffectiveGrants:async({scope,purpose})=>flags.noGrant?[]:[{grantId:'66666666-6666-4666-8666-666666666666',ownerShineId:shineId,appId:'shine.ske-commercial-fixture',scope,purpose,resourceSelector:{resourceCategory:'knowledge.synthetic-public'},status:flags.revoked?'revoked':'active',expiresAt:new Date(flags.expiredGrant?Date.now()-1:until).toISOString()}],
 evaluateDependencyAdmission:async()=>({admissionState:flags.degraded?'admit-degraded':flags.outage?'unavailable':'admit',reasonCode:'synthetic-fixture'}),
 evaluateDefence:async()=>({decision:flags.veto?'deny':'allow',evidenceRef:'defence://synthetic-fixture'}),
 writeAuditEvent:async e=>{if(flags.auditFail||flags.lateAudit&&dispatches>flags.lateAudit)throw Error('audit unavailable');audits.push(e);return true}
};
const resolvePrincipal=async()=>({...principal,active:!flags.inactive,generation:flags.oldGeneration?14:15});
const resolveCapability=async({appId,operation,purpose,audience,generation})=>({synthetic:true,active:!flags.capabilityDenied,appId,operation,scope:operation,purpose,audience,generation,validUntil:until});
const resolveService=async()=>({retrieve:async(...args)=>{dispatches++;const r=await service.retrieve(...args);if(flags.revokeDuring)flags.revoked=true;return r},page:async p=>{dispatches++;return service.page(p)},ack:async p=>{dispatches++;return service.ack(p)}});
const makeGateway=()=>createSkeGateway({adapters,resolvePrincipal,resolveCapability,consumeNonce:createGatewayNonceConsumer({query}),resolveService});
const base={scope:'public',synthetic:true,modelBudget:0,embeddingBudget:0,context:{locale:'en-AU',jurisdiction:'global',units:'metric',audience:'public',profile:'general'},maxContextBytes:16384,policyGeneration:15};
const exactQ={...base,canonicalKey:a.canonicalKey,revisionId:persistentRevisionId(a.version,a.hash),contentHash:a.hash};
const signed=(operation='get',payload=exactQ,patch={},key=caller.privateKey)=>{
 const now=Date.now();return signSyntheticGatewayRequest({contract:'ske-gateway-synthetic-v1',app:'doom',generation:15,operation,purpose:'knowledge.public-learning',audience:'foundation.ske',sessionId,keyId:'caller-fixture',nonce:nonce(),issuedAt:now,expiresAt:now+30000,payload,...patch},key);
};
const request=(envelope=signed(),authContext=auth,gateway=makeGateway())=>gateway({envelope,authContext});

const transport={retrieve:(op,q)=>request(signed(op,q)),page:q=>request(signed('revocations',q)),ack:q=>request(signed('ack',q))};
const store=()=>createDoomSnapshotStore({query:bridge('ske_doom_store',actor),generation:15});
let offset=0;
const makeConsumer=(svc=transport,st=store())=>createDurableDoomConsumer({store:st,service:svc,generation:15,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},clock:()=>Date.now()+offset,reviewerTrust:trust,existingCards:[{id:'standalone-fixture'}]});
const q2={...exactQ,canonicalKey:b.canonicalKey,revisionId:persistentRevisionId(b.version,b.hash),contentHash:b.hash};



const queueActor='ske_commercial_fixture_queue',adminActor='ske_commercial_fixture_admin',revokeActor='ske_commercial_fixture_revoke',outside='ske_commercial_fixture_outside';
run('create role '+queueActor+' nologin; create role '+adminActor+' nologin; create role '+revokeActor+' nologin; create role '+outside+' nologin; grant ske_queue to '+queueActor+'; grant ske_graph_admin to '+adminActor+'; grant ske_revoke to '+revokeActor+';');
const people={ske_queue:queueActor,ske_ingest:author,ske_review:reviewer,ske_graph_admin:adminActor,ske_revoke:revokeActor,ske_graph:actor,ske_doom_store:actor};
const grantMap=new Map();
const purpose='knowledge.synthetic-operation';
for(const spec of executorContracts){
 const dbPrincipal=people[spec.role];
 const id=run("insert into knowledge.executor_grants(principal,executor_role,shine_id,session_id,credential_id,app_id,generation,operation,valid_until_ms) values("+[literal(dbPrincipal),literal(spec.role),literal(shineId),literal(sessionId),literal(credentialId),"'shine.ske-commercial-fixture'",1,literal(spec.operation),until].join(',')+") returning id;",'ske_graph_admin');
 grantMap.set(spec.operation,{id,principal:dbPrincipal,role:spec.role,operation:spec.operation,shineId,sessionId,credentialId,appId:'shine.ske-commercial-fixture',active:true,generation:1,validUntil:until});
}
const execScopes=executorContracts.map(s=>({scope:'knowledge.executor.'+s.operation+'.v1',purpose,resourceCategory:'knowledge.synthetic-public'}));

const stageApp='shine.ske-commercial-fixture',provider='ske-commercial-fixture',issuerUrl='https://ske-commercial.example.invalid/auth/v1';
const token='synthetic-commercial-app-token-'+nonce(),tokenHash=createHash('sha256').update(token).digest('hex');
const fakeJwt='e30.'+Buffer.from(JSON.stringify({iss:issuerUrl,session_id:sessionId})).toString('base64url')+'.synthetic';
const subject='synthetic-commercial-user';
const resourceId=randomUUID();
const manifest={appId:stageApp,name:'SKE synthetic staging fixture',foundation:{requestedScopes:execScopes}};
run("insert into foundation.app_registry(app_id,manifest_version,manifest) values("+[literal(stageApp),"'1.0.0'",literal(JSON.stringify(manifest))+'::jsonb'].join(',')+"); insert into foundation.shine_identities(shine_id) values("+literal(shineId)+") on conflict do nothing; insert into foundation.identity_providers(provider_id,kind,project_url,issuer,publishable_key) values("+[literal(provider),"'supabase-auth'","'https://ske-commercial.example.invalid'",literal(issuerUrl),"'synthetic-publishable-fixture'"].join(',')+"); insert into foundation.app_identity_providers(app_id,provider_id) values("+literal(stageApp)+","+literal(provider)+"); insert into foundation.identity_bindings(provider,provider_subject,shine_id,verified_at) values("+[literal(provider),literal(subject),literal(shineId),'now()'].join(',')+"); insert into foundation.app_credentials(credential_id,app_id,token_hash,expires_at) values("+[literal(credentialId),literal(stageApp),literal(tokenHash),"now()+interval '10 minutes'"].join(',')+"); insert into foundation.vault_resources(resource_id,owner_shine_id,category,sensitivity) values("+[literal(resourceId),literal(shineId),"'knowledge.synthetic-public'","'personal'"].join(',')+");");
const foundationGrants=new Map();
for(const scope of execScopes){const id=randomUUID();foundationGrants.set(scope.scope,id);run("insert into foundation.access_grants(grant_id,owner_shine_id,app_id,scope,purpose,resource_category,consent_method,consent_recorded_at,expires_at) values("+[literal(id),literal(shineId),literal(stageApp),literal(scope.scope),literal(scope.purpose),"'knowledge.synthetic-public'","'admin-authorised'",'now()', "now()+interval '10 minutes'"].join(',')+");")}
let sessionActive=true,providerActive=true,auditHealthy=true,dependency='admit',monitoringHealthy=true,rollbackReady=true;
const runtimeAuth={appToken:token,jwt:fakeJwt};
const sqlTag=async(strings,...values)=>{
 let s=strings[0];for(let k=0;k<values.length;k++)s+=literal(values[k])+strings[k+1];s=s.trim();
 if(!/^(select|insert into foundation\.access_audit_events)\b/i.test(s))throw Error('unexpected runtime fixture SQL');
 if(!auditHealthy&&s.startsWith('insert'))throw Error('audit unavailable');
 const command=s.startsWith('insert')?'with q as ('+s+') select row_to_json(q) from q;':'select row_to_json(q) from ('+s+') q;';
 const v=run(command,'foundation_gateway');return v?v.split('\n').map(JSON.parse):[];
};
const runtime=createSupabaseRuntimeAdapters({sql:sqlTag,defenceGate:async()=>({decision:flags.veto?'deny':'allow',evidenceRef:'defence://synthetic-stage'}),fetchImpl:async(url,options)=>{
 if(url!=='https://ske-commercial.example.invalid/auth/v1/user'||options.headers.Authorization!=='Bearer '+fakeJwt||!providerActive||!sessionActive)return {ok:false};
 return {ok:true,json:async()=>({id:subject})};
}});
const execAdapters={...runtime,
 verifyIdentity:async args=>{const v=await runtime.verifyIdentity(args);return sessionActive&&v?.sessionId===sessionId?v:null},
 evaluateDependencyAdmission:async()=>({admissionState:dependency,reasonCode:'synthetic-fixture-no-live-policy'})
};
const recoveryKeys=generateKeyPairSync('ed25519'),recoveryTrust={keyId:'independent-recovery',publicKey:recoveryKeys.publicKey};
let queryCalls=0,failOutcome=false;
function makeExec(role,{dbActor=people[role],principalOverride={},grantOverride=null}={}){
 const q=bridge(role,dbActor);
 return createTrustedExecutor({role,principal:{dbPrincipal:people[role],shineId,sessionId,credentialId,appId:'shine.ske-commercial-fixture',app:'doom',generation:15,queuePrincipal:queueActor,...principalOverride},authContext:runtimeAuth,adapters:execAdapters,resolveGrant:async({operation})=>grantOverride??grantMap.get(operation),reviewerTrust:trust,recoveryTrust,transferTrust:p=>verifySyntheticTransfer(p,{app:'doom',generation:15,keyId:'transfer-fixture'},transfer.publicKey)!==null,query:async(sql,args)=>{queryCalls++;if(failOutcome&&sql.includes('finish_executor')&&args[1]==='completed')throw Error('audit unavailable');return q(sql,args)}});
}
const call=(ex,op,args)=>ex(executorContracts.find(s=>s.operation===op).sql,args);

const graphExec=makeExec('ske_graph');
const scopedGraph=createDurableGraphAdapter({query:graphExec,app:'doom',generation:15,includeProvenance:true,reviewerTrust:trust,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const scopedService=createDurableRevocationService({query:graphExec,graph:scopedGraph,app:'doom',generation:15,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const durableStore=createDoomSnapshotStore({query:makeExec('ske_doom_store'),generation:15});
const consumer=createDurableDoomConsumer({store:durableStore,service:scopedService,generation:15,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},reviewerTrust:trust,clock:Date.now,existingCards:[{id:'standalone-fixture'}]});

const authority=()=>createRecoveryAuthority({query:graphExec,generation:15,principal:actor,issuer:{keyId:recoveryTrust.keyId,privateKey:recoveryKeys.privateKey},trust:recoveryTrust});
const freshCore=(st=durableStore,svc=scopedService)=>createDurableDoomConsumer({store:st,service:svc,generation:15,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},reviewerTrust:trust,clock:Date.now,existingCards:[{id:'standalone-fixture'}]});
const wrapped=(st=durableStore,svc=scopedService,authz=authority(),minimumSerial=0)=>createAnchoredDoomConsumer({consumer:freshCore(st,svc),store:st,authority:authz,generation:15,principal:actor,trust:recoveryTrust,minimumSerial});

const head=process.env.GITHUB_SHA;
if(!/^[0-9a-f]{40}$/.test(head??'')||process.env.GITHUB_ACTIONS!=='true')throw Error('CI candidate head required');
const gateKeys=new Map(stagingGates.map(g=>[g,generateKeyPairSync('ed25519')]));
const gateTrust=id=>{const k=gateKeys.get(id);return k?{gate:id,active:true,synthetic:true,publicKey:k.publicKey}:null};
const now=Date.now();
const evidence=stagingGates.map(g=>signStagingEvidence({contract:'ske-staging-evidence-v1',head,appId:stageApp,environment:'disposable-ci',gate:g,evidenceHash:createHash('sha256').update('synthetic-fixture:'+g).digest('hex'),observedAt:now,expiresAt:now+240000,keyId:g,synthetic:true,publishable:false},gateKeys.get(g).privateKey));
const route=()=>row("select foundation.evaluate_gateway_route_policy_v1('POST','/v1/knowledge/ske','production',now());");
check(route().policyState==='not-registered','actual Foundation route registry denies unregistered SKE route');
const isolation=()=>run("select count(*) from pg_roles where rolname in ('ske_queue','ske_ingest','ske_review','ske_graph_admin','ske_revoke','ske_graph','ske_doom_store') and not rolcanlogin and not rolsuper and not rolbypassrls;")==='7'&&run("select not has_schema_privilege('anon','knowledge','USAGE') and not has_schema_privilege('authenticated','knowledge','USAGE') and not has_table_privilege('foundation_gateway','knowledge.signed_reviewer_receipts','SELECT');")==='t';
check(isolation(),'actual database role isolation prerequisites');
const temp=mkdtempSync(join(tmpdir(),'ske-stage-floor-'));
try{
const floorKeys=generateKeyPairSync('ed25519'),floorTrust={keyId:'stage-independent-floor',publicKey:floorKeys.publicKey};
const floor=createExternalRecoveryFloor({path:join(temp,'floor.json'),generation:15,principal:actor,issuer:{keyId:floorTrust.keyId,privateKey:floorKeys.privateKey},trust:floorTrust,anchorTrust:recoveryTrust});
floor.initialize();
const fenced=createExternallyFencedAuthority({authority:authority(),floor,generation:15,principal:actor,anchorTrust:recoveryTrust,epoch:1});
const core=wrapped(durableStore,scopedService,fenced);
check((await core.sync()).state==='synced','actual external signed recovery authority baseline');
const monitor=()=>{
 const rows=row("select json_build_object('unmatchedAdmissions',count(*) filter(where o.request_id is null),'oldestPendingMs',coalesce(max(greatest(0,knowledge.now_ms()-a.admitted_ms)) filter(where o.request_id is null),0)) from knowledge.executor_admissions a left join knowledge.executor_outcomes o using(request_id) join knowledge.executor_grants g on g.id=a.grant_id where g.app_id="+literal(stageApp)+";");
 return evaluateStagingMonitoring({observedAt:Date.now(),...rows,revocationPending:false,checkpointExpired:false,recoveryMismatch:false,capacityHold:false});
};
check(monitor(),'actual scoped durable audit has no unmatched admissions');
let recoveryCurrent=true,reviewerTrusted=true,overrideEvidence=null;
const observe=async()=>({environment:'disposable-ci',isolated:true,routeRegistered:route().policyState!=='not-registered',credentialActive:(await runtime.verifyAppCaller({authContext:runtimeAuth,claimedAppId:stageApp}))?.credentialId===credentialId,sessionActive:(await execAdapters.verifyIdentity({authContext:runtimeAuth,claimedAppId:stageApp}))?.shineId===shineId,policyState:dependency,auditHealthy,executorIsolated:isolation(),reviewerTrusted:reviewerTrusted&&verifyIndividualReview(signedA,{revisionId:signedA.body.revisionId,contentHash:signedA.body.contentHash,evidenceHash:signedA.body.evidenceHash,validUntil:until},trust,Date.now()),recoveryCurrent:recoveryCurrent&&floor.read().epoch===1&&floor.read().anchor!==null,monitoringHealthy:monitoringHealthy&&monitor(),rollbackReady});
const gate=createOfflineStagingGate({head,appId:stageApp,trust:gateTrust,readEvidence:async()=>overrideEvidence??evidence,observe,operations:{get:async q=>scopedService.retrieve('get',q),sync:async()=>core.sync(),import:async q=>core.importOne(q)}});
const get=()=>gate.run({environment:'disposable-ci',operation:'get',args:[exactQ]});
const result=await get();
check(result.state==='offline-admitted'&&result.productionState==='HOLD'&&result.result.state==='ok'&&result.result.reviewerReceipt,'actual Foundation runtime identity, grants, audit and constrained signed retrieval');
check(run("select count(*) from foundation.access_audit_events where app_id="+literal(stageApp)+" and decision='allow';")!=='0','actual durable Foundation access audit receipts');
check(run("select count(*) from knowledge.executor_admissions a join foundation.access_audit_events f on f.event_id=a.foundation_trace where f.app_id="+literal(stageApp)+";")!=='0','executor admission correlates actual Foundation audit trace');
check((await gate.run({environment:'disposable-ci',operation:'import',args:[exactQ]})).state==='offline-admitted'&&(await core.preview()).length===1,'anchored signed consumer import through staging gate');

const doomHead='69dd3e77d6c424e4038fd413588da68af00583fa';
const commercialKeys=new Map(commercialGates.map(g=>[g,generateKeyPairSync('ed25519')]));
const approvalTrust=id=>commercialKeys.has(id)?{active:true,synthetic:true,gate:id,publicKey:commercialKeys.get(id).publicKey}:null;
const readRights=async ids=>{
 const unique=[...new Set(ids)];
 if(unique.some(x=>!rightsIds.includes(x)))throw Error('unrecognized rights');
 return row("select coalesce(jsonb_agg(jsonb_build_object('rightsId',r.id,'sourceUri',s.uri,'attribution',r.attribution,'proofHash',a.proof_hash,'termsUri',a.terms_uri,'licenceClass',a.licence_class,'rightsEvidence',r.rights_evidence,'assetScope',a.asset_scope,'originGroup',a.origin_group,'commercial',r.commercial_allowed,'adaptation',a.adaptation_allowed,'redistribution',a.redistribution_allowed,'acquisition',a.acquisition_allowed,'thirdPartyCleared',a.third_party_cleared,'attributionChecked',a.attribution_checked,'territory',r.territory,'eligible',(r.commercial_allowed and r.territory='global' and length(btrim(r.attribution))>0 and r.valid_until>statement_timestamp() and a.disposition='approved' and a.review_until>statement_timestamp() and not exists(select 1 from knowledge.source_rights_withdrawals w where w.rights_id=r.id)),'validUntil',floor(extract(epoch from r.valid_until)*1000)::bigint,'reviewUntil',floor(extract(epoch from a.review_until)*1000)::bigint,'synthetic',true) order by r.id),'[]'::jsonb) from knowledge.source_rights r join knowledge.sources s on s.id=r.source_id join knowledge.source_assessments a on a.rights_id=r.id where r.id in ("+unique.map(literal).join(',')+");",'ske_rights');
};
let entitlement={synthetic:true,activeSession:true,subject:shineId,subscription:{subject:shineId,plan:'pro',currency:'AUD',status:'active',paidThrough:Math.floor(Date.now()/1000)+600,cancelAtPeriodEnd:false,revision:1,checkedAt:Math.floor(Date.now()/1000)}};
let approvalOverride=null,rightsOverride=null;
const approvedByFixtures=b=>commercialGates.map(g=>signCommercialEvidence({contract:'ske-doom-commercial-review-v1',...b,gate:g,issuedAt:Date.now(),expiresAt:Date.now()+240000,keyId:g,synthetic:true,publishable:false},commercialKeys.get(g).privateKey));
// Fixed binding derived from actual stored snapshot and current rights, not a caller-chosen digest.
const snap=JSON.parse((await durableStore.load()).snapshots[0].snapshot_json);
const rightsManifest=reviewRightsManifest(snap.evidenceJson,await readRights(rightsIds),Date.now(),snap.signedTransfer.validUntil);
check(rightsManifest?.length===2,'both independently assessed corroborating rights included');
const binding={stageHead:head,doomHead,revisionId:snap.revisionId,evidenceHash:snap.signedTransfer.evidenceHash,cardHash:commercialDigest(snap.card),rightsHash:commercialDigest(rightsManifest),tier:'lite'};
const liteApproval=approvedByFixtures(binding),proApproval=approvedByFixtures({...binding,tier:'pro'});
const commercial=createDoomCommercialReview({stageHead:head,doomHead,generation:15,gate,store:durableStore,consumer:core,readRights:async ids=>rightsOverride??await readRights(ids),readEntitlement:async()=>entitlement,readApprovals:async b=>approvalOverride??(b.tier==='lite'?liteApproval:proApproval),approvalTrust,reviewerTrust:trust,transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey}});
const preview=(tier='lite',extra={})=>commercial.preview({environment:'disposable-ci',tier,query:exactQ,...extra});
const lite=await preview();
check(lite.state==='review-only'&&lite.publishable===false&&lite.productionState==='HOLD'&&!lite.catalogueWrite&&!lite.paymentEnabled&&!lite.aiEnabled,'Lite isolated review cannot activate commercial features');
check(validCard(lite.card)&&lite.rights.length===2&&lite.card.sourceNote.includes('Fixture credit 1'),'pinned card and complete corroborating attribution');
check((await preview('pro')).state==='review-only','actual pinned Pro subscription permits synthetic review');
check((await preview('pro_plus')).state==='held','Pro+ remains disabled');
const good=entitlement;
entitlement={...good,activeSession:false};check((await preview('pro')).state==='held','inactive paid session denied');
entitlement={...good,subscription:{...good.subscription,subject:randomUUID()}};check((await preview('pro')).state==='held','cross-account paid entitlement denied');
entitlement={...good,subscription:{...good.subscription,checkedAt:Math.floor(Date.now()/1000)-901}};check((await preview('pro')).state==='held','stale paid entitlement denied');
entitlement={...good,subscription:{...good.subscription,status:'refunded'}};check((await preview('pro')).state==='held','refunded subscription denied');
entitlement=good;
approvalOverride=liteApproval.filter(e=>e.body.gate!=='cass');check((await preview()).state==='held','missing Cass fixture attestation denies review');
approvalOverride=liteApproval.filter(e=>e.body.gate!=='owner');check((await preview()).state==='held','missing owner fixture attestation denies review');
approvalOverride=[{...liteApproval[0],signature:'0'.repeat(128)},...liteApproval.slice(1)];check((await preview()).state==='held','forged commercial attestation denied');
approvalOverride=approvedByFixtures({...binding,cardHash:'f'.repeat(64)});check((await preview()).state==='held','approval for another card denied');
approvalOverride=proApproval;check((await preview()).state==='held','paid attestation not interchangeable with Lite');
approvalOverride=null;
rightsOverride=rightsManifest.slice(0,1);check((await preview()).state==='held','missing corroborating licence denied');
rightsOverride=rightsManifest.map(r=>({...r,licenceClass:'cc-by-nc'}));check((await preview()).state==='held','noncommercial licence denied');
rightsOverride=rightsManifest.map(r=>({...r,attribution:'Changed attribution'}));check((await preview()).state==='held','altered attribution denied');
rightsOverride=rightsManifest.map(r=>({...r,redistribution:false}));check((await preview()).state==='held','redistribution denial honoured');
rightsOverride=null;
check((await preview('lite',{environment:'production'})).state==='held','production commercial request denied');
check((await preview('lite',{query:{...exactQ,modelBudget:1}})).state==='held','paid model request denied');
run("insert into knowledge.source_rights_withdrawals(rights_id,reason) values("+literal(rightsIds[1])+",'Synthetic commercial withdrawal');",'ske_rights');
check((await preview()).state==='held','current source withdrawal immediately denies commercial review');
check((await core.sync()).state==='synced'&&(await core.preview()).length===0,'actual signed revocation suppresses anchored snapshot');
check(commercial.standalone()[0].id==='standalone-fixture','standalone survives commercial hold');
check(run("select count(*) from knowledge.publication_snapshots where version_id="+literal(a.version)+";")==='0','no publication created');
if(count!==34)throw Error('GO09 case count changed');
console.log('SKE-TGS-003 GO 09 commercial: '+count+' cases PASS');
// GO10 final cross-boundary checks using the same real signed commercial fixture.
count=0;
const retained=await durableStore.load(),manifestBefore=recoveryManifest(retained,15,actor);
check(retained.snapshots.length===1&&JSON.parse(retained.snapshots[0].snapshot_json).revisionId===snap.revisionId,'GO10 immutable withdrawn snapshot retained');
check(floor.read().anchor.body.through>=1&&floor.read().anchor.body.manifest.snapshots.length===1,'GO10 external recovery commitment records withdrawal and snapshot');
const moved=(await call(makeExec('ske_doom_store'),'snapshot.compact',[15,100])).rows[0].result;
check(moved>0&&JSON.stringify(recoveryManifest(await durableStore.load(),15,actor))===JSON.stringify(manifestBefore),'GO10 archive preserves externally anchored history');
const recovered=wrapped(durableStore,scopedService,fenced);
check((await recovered.sync()).state==='synced'&&(await recovered.preview()).length===0,'GO10 fresh consumer replays archived history without resurrecting withdrawn knowledge');
check((await readRights(rightsIds)).some(r=>r.eligible===false),'GO10 independent commercial rights authority reflects withdrawal');
check(recovered.standalone()[0].id==='standalone-fixture'&&run("select count(*) from knowledge.publication_snapshots where version_id="+literal(a.version)+";")==='0','GO10 standalone recovery remains separate from publication');
}finally{rmSync(temp,{recursive:true,force:true})}
console.log('SKE-TGS-003 GO 10 lifecycle: '+count+' cases PASS');
