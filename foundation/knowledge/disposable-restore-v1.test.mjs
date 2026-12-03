import {createExternalRecoveryFloor,createExternallyFencedAuthority} from './external-recovery-floor-v1.mjs';
import {performance} from 'node:perf_hooks';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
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
const container=process.env.SKE_RESTORE_POSTGRES_CONTAINER;
if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||process.env.SKE_DISPOSABLE_RESTORE!=='1'||!/^[0-9a-f]{64}$/.test(container??'')||process.env.PGPORT!=='5432'||process.env.PGPASSWORD!=='postgres')throw Error('isolated CI restore required');
const docker=(args,options={})=>execFileSync('docker',args,{encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024,...options}).trim();
const image=docker(['inspect','--format','{{.Config.Image}}',container]);
if(image!=='postgres:17')throw Error('unexpected disposable service image');
const args=['-X','-qAt','-v','ON_ERROR_STOP=1'];
const baselineSize=Number(execFileSync('psql',[...args,'-c','select pg_database_size(current_database());'],{encoding:'utf8'}).trim());
const free=Number(execFileSync('df',['-Pk','.'],{encoding:'utf8'}).trim().split('\n').at(-1).trim().split(/\s+/)[3])*1024;
if(baselineSize>128*1024**2||free<4*1024**3)throw Error('restore resource guard');
const literal=x=>x===null?'null':typeof x==='number'||typeof x==='boolean'?String(x):"'"+String(x).replaceAll("'","''")+"'";
const run=(sql,role='postgres',actor=null)=>execFileSync('psql',args,{input:(actor?'set session authorization '+actor+';\n':'')+'set role '+role+';\n'+sql,encoding:'utf8',timeout:15000,maxBuffer:1024*1024,stdio:['pipe','pipe','pipe']}).trim();
const row=(sql,role,actor)=>JSON.parse(run(sql,role,actor));
let count=0;const check=(b,name)=>{if(!b)throw Error(name);count++;console.log('PASS '+name)};
const denied=async(f,name)=>{let ok=false;try{await f()}catch(e){ok=true}check(ok,name)};
const author='ske_restore_fixture_author',reviewer='ske_restore_fixture_reviewer';
run('create role '+author+' nologin; create role '+reviewer+' nologin; grant ske_ingest,ske_review to '+author+'; grant ske_review to '+reviewer+';');
const ids=['00000000-0000-4000-8000-000000001301','00000000-0000-4000-8000-000000001302'];
const rightsIds=['00000000-0000-4000-8000-000000001311','00000000-0000-4000-8000-000000001312'];
const uris=['https://example.invalid/restore-original','https://example.invalid/restore-support'];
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


const a=await approved('restore-a'),b=await approved('restore-b');
const keys=generateKeyPairSync('ed25519'),key2=generateKeyPairSync('ed25519'),badKey=generateKeyPairSync('ed25519');
const trustMap=new Map();const trust=id=>trustMap.get(id);
const from=Date.now()-1000,keyUntil=Date.now()+1800000;
function register(id,g,pair,expiry=keyUntil){
 run("insert into knowledge.reviewer_keys(key_id,reviewer,generation,fingerprint,valid_from_ms,valid_until_ms) values("+[literal(id),literal(reviewer),g,literal(reviewerFingerprint(pair.publicKey)),from,expiry].join(',')+");",'ske_graph_admin');
 for(const x of trustMap.values())x.currentGeneration=g;
 trustMap.set(id,{synthetic:true,reviewer,generation:g,currentGeneration:g,active:true,revoked:false,publicKey:pair.publicKey,validFrom:from,validUntil:expiry});
}
register('restore-reviewer-1',1,keys);
const reviewQuery=bridge('ske_review',reviewer),seal=createSignedReviewAdapter({reviewQuery,trust});
const signedA=await seal.seal(a.version,'restore-reviewer-1',keys.privateKey);
const signedB=await seal.seal(b.version,'restore-reviewer-1',keys.privateKey);
check(signedA.body.author!==signedA.body.reviewer,'independent reviewer bound to SQL identity');
check((await seal.seal(a.version,'restore-reviewer-1',keys.privateKey)).signature===signedA.signature,'immutable seal replay');

const actor='ske_restore_fixture_doom';
run('create role '+actor+' nologin; grant ske_graph,ske_doom_store to '+actor+';');
const until=Date.now()+300000;
run("insert into knowledge.graph_app_grants(app,generation,principal,active,valid_until_ms) values('doom',13,"+literal(actor)+",true,"+until+");",'ske_graph_admin');
const pa=run('select knowledge.pin_revision('+["'doom'",13,literal(a.version),until].join(',')+');','ske_review',reviewer);
const pb=run('select knowledge.pin_revision('+["'doom'",13,literal(b.version),until].join(',')+');','ske_review',reviewer);
run('select knowledge.review_edge('+["'doom'",13,literal(pa),literal(pb),"'related'","'Editorial association'",until].join(',')+');','ske_review',reviewer);
const transfer=generateKeyPairSync('ed25519'),signing=generateKeyPairSync('ed25519'),caller=generateKeyPairSync('ed25519'),attacker=generateKeyPairSync('ed25519');
const nonce=()=>randomBytes(32).toString('hex');
const rawQuery=bridge('ske_graph',actor),query=createScopedGatewayExecutor({query:rawQuery,app:'doom',generation:13});
const graph=createDurableGraphAdapter({query,app:'doom',generation:13,includeProvenance:true,reviewerTrust:trust,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const service=createDurableRevocationService({query,graph,app:'doom',generation:13,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const shineId='11111111-1111-4111-8111-111111111111',sessionId='22222222-2222-4222-8222-222222222222',credentialId='33333333-3333-4333-8333-333333333333';
const principal={synthetic:true,active:true,app:'doom',appId:'shine.doom',shineId,sessionId,credentialId,generation:13,keyId:'caller-fixture',validUntil:until,publicKey:caller.publicKey};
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
const resolvePrincipal=async()=>({...principal,active:!flags.inactive,generation:flags.oldGeneration?12:13});
const resolveCapability=async({appId,operation,purpose,audience,generation})=>({synthetic:true,active:!flags.capabilityDenied,appId,operation,scope:operation,purpose,audience,generation,validUntil:until});
const resolveService=async()=>({retrieve:async(...args)=>{dispatches++;const r=await service.retrieve(...args);if(flags.revokeDuring)flags.revoked=true;return r},page:async p=>{dispatches++;return service.page(p)},ack:async p=>{dispatches++;return service.ack(p)}});
const makeGateway=()=>createSkeGateway({adapters,resolvePrincipal,resolveCapability,consumeNonce:createGatewayNonceConsumer({query}),resolveService});
const base={scope:'public',synthetic:true,modelBudget:0,embeddingBudget:0,context:{locale:'en-AU',jurisdiction:'global',units:'metric',audience:'public',profile:'general'},maxContextBytes:16384,policyGeneration:13};
const exactQ={...base,canonicalKey:a.canonicalKey,revisionId:persistentRevisionId(a.version,a.hash),contentHash:a.hash};
const signed=(operation='get',payload=exactQ,patch={},key=caller.privateKey)=>{
 const now=Date.now();return signSyntheticGatewayRequest({contract:'ske-gateway-synthetic-v1',app:'doom',generation:13,operation,purpose:'knowledge.public-learning',audience:'foundation.ske',sessionId,keyId:'caller-fixture',nonce:nonce(),issuedAt:now,expiresAt:now+30000,payload,...patch},key);
};
const request=(envelope=signed(),authContext=auth,gateway=makeGateway())=>gateway({envelope,authContext});

const transport={retrieve:(op,q)=>request(signed(op,q)),page:q=>request(signed('revocations',q)),ack:q=>request(signed('ack',q))};
const store=()=>createDoomSnapshotStore({query:bridge('ske_doom_store',actor),generation:13});
let offset=0;
const makeConsumer=(svc=transport,st=store())=>createDurableDoomConsumer({store:st,service:svc,generation:13,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},clock:()=>Date.now()+offset,reviewerTrust:trust,existingCards:[{id:'standalone-fixture'}]});
const q2={...exactQ,canonicalKey:b.canonicalKey,revisionId:persistentRevisionId(b.version,b.hash),contentHash:b.hash};



const queueActor='ske_restore_fixture_queue',adminActor='ske_restore_fixture_admin',revokeActor='ske_restore_fixture_revoke',outside='ske_restore_fixture_outside';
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
 return createTrustedExecutor({role,principal:{dbPrincipal:people[role],shineId,sessionId,credentialId,appId:'shine.doom',app:'doom',generation:13,queuePrincipal:queueActor,...principalOverride},authContext:auth,adapters:execAdapters,resolveGrant:async({operation})=>grantOverride??grantMap.get(operation),reviewerTrust:trust,recoveryTrust,transferTrust:p=>verifySyntheticTransfer(p,{app:'doom',generation:13,keyId:'transfer-fixture'},transfer.publicKey)!==null,query:async(sql,args)=>{queryCalls++;if(failOutcome&&sql.includes('finish_executor')&&args[1]==='completed')throw Error('audit unavailable');return q(sql,args)}});
}
const call=(ex,op,args)=>ex(executorContracts.find(s=>s.operation===op).sql,args);

const graphExec=makeExec('ske_graph');
const scopedGraph=createDurableGraphAdapter({query:graphExec,app:'doom',generation:13,includeProvenance:true,reviewerTrust:trust,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
const scopedService=createDurableRevocationService({query:graphExec,graph:scopedGraph,app:'doom',generation:13,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
const durableStore=createDoomSnapshotStore({query:makeExec('ske_doom_store'),generation:13});
const consumer=createDurableDoomConsumer({store:durableStore,service:scopedService,generation:13,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},reviewerTrust:trust,clock:Date.now,existingCards:[{id:'standalone-fixture'}]});

const authority=()=>createRecoveryAuthority({query:graphExec,generation:13,principal:actor,issuer:{keyId:recoveryTrust.keyId,privateKey:recoveryKeys.privateKey},trust:recoveryTrust});
const freshCore=(st=durableStore,svc=scopedService)=>createDurableDoomConsumer({store:st,service:svc,generation:13,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:signing.publicKey},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},reviewerTrust:trust,clock:Date.now,existingCards:[{id:'standalone-fixture'}]});
const wrapped=(st=durableStore,svc=scopedService,authz=authority(),minimumSerial=0)=>createAnchoredDoomConsumer({consumer:freshCore(st,svc),store:st,authority:authz,generation:13,principal:actor,trust:recoveryTrust,minimumSerial});

const suffix=randomBytes(12).toString('hex'),names=['stale','current','interrupted'].map(x=>'ske_restore_'+x+'_'+suffix);
const dir=mkdtempSync(join(tmpdir(),'ske-external-floor-')),floorPath=join(dir,'floor.json');
const floorKeys=generateKeyPairSync('ed25519'),floorTrust={keyId:'external-floor-fixture',publicKey:floorKeys.publicKey};
const makeFloor=(path=floorPath)=>createExternalRecoveryFloor({path,generation:13,principal:actor,issuer:{keyId:floorTrust.keyId,privateKey:floorKeys.privateKey},trust:floorTrust,anchorTrust:recoveryTrust});
const floor=makeFloor();
const fence=(epoch=floor.read().epoch)=>createExternallyFencedAuthority({authority:authority(),floor:makeFloor(),generation:13,principal:actor,anchorTrust:recoveryTrust,epoch});
const guarded=(epoch=floor.read().epoch)=>wrapped(durableStore,scopedService,fence(epoch));
const pg=(tool,args,options={})=>docker(['exec','-e','PGPASSWORD=postgres',container,tool,...args],options);
const sql=(db,s)=>execFileSync('psql',[...args,'-d',db,'-c',s],{encoding:'utf8',timeout:20000,maxBuffer:8*1024*1024}).trim();
const sha=x=>createHash('sha256').update(x).digest('hex');
const stats={contract:'ske-disposable-restore-v1',backup:{},restore:{},restartMs:null,staleDetectionMs:null,recoveryMs:null,relationCount:null,cleanup:false};
const archives=[];
const created=[];
function fingerprint(db){
 const tables=JSON.parse(sql(db,"select json_agg(relname order by relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='knowledge' and c.relkind='r';"));
 if(!Array.isArray(tables)||tables.some(x=>!/^[a-z_][a-z0-9_]*$/.test(x)))throw Error('invalid table inventory');
 const union=tables.map(t=>"select '"+t+"' as name,encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text)::text,'[]'),'UTF8')),'hex') as digest from knowledge."+t+" r").join(' union all ');
 const data=JSON.parse(sql(db,"select jsonb_object_agg(name,digest) from ("+union+")x;"));
 // Compare semantic ACL grants including grantor, grantee and grant option, not storage order/default representation.
 const metadata=JSON.parse(sql(db,"select jsonb_build_object('tables',(select jsonb_agg(jsonb_build_array(c.relname,c.relrowsecurity,c.relforcerowsecurity,pg_get_userbyid(c.relowner),(select jsonb_agg(jsonb_build_array(a.grantor::regrole::text,a.grantee::regrole::text,a.privilege_type,a.is_grantable) order by a.grantor::regrole::text,a.grantee::regrole::text,a.privilege_type,a.is_grantable) from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a)) order by c.relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='knowledge' and c.relkind='r'),'constraints',(select jsonb_agg(jsonb_build_array(c.relname,k.conname,pg_get_constraintdef(k.oid),k.convalidated) order by c.relname,k.conname) from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='knowledge'),'policies',(select jsonb_agg((to_jsonb(p)-'roles')||jsonb_build_object('roles',(select jsonb_agg(r::text order by r::text) from unnest(p.roles) r)) order by p.tablename,p.policyname) from pg_policies p where schemaname='knowledge'),'triggers',(select jsonb_agg(jsonb_build_array(c.relname,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid)) order by c.relname,t.tgname) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='knowledge' and not t.tgisinternal));"));
 return {tables:tables.length,dataHash:sha(JSON.stringify(data)),metadataHash:sha(JSON.stringify(metadata)),data,metadata};
}
function sameFingerprint(db,expected){
 const actual=fingerprint(db);
 if(actual.tables===expected.tables&&actual.dataHash===expected.dataHash&&actual.metadataHash===expected.metadataHash)return true;
 const dataDiff=Object.keys({...expected.data,...actual.data}).filter(k=>expected.data[k]!==actual.data[k]);
 const metaDiff=Object.keys({...expected.metadata,...actual.metadata}).filter(k=>JSON.stringify(expected.metadata[k])!==JSON.stringify(actual.metadata[k]));
 console.log('SKE_RESTORE_PARITY_DIFFERENCE '+JSON.stringify({database:db,tableCounts:[expected.tables,actual.tables],dataDiff,metaDiff,metadata:metaDiff.map(k=>({kind:k,expected:expected.metadata[k]?.filter(x=>!actual.metadata[k]?.some(y=>JSON.stringify(y)===JSON.stringify(x))),actual:actual.metadata[k]?.filter(x=>!expected.metadata[k]?.some(y=>JSON.stringify(y)===JSON.stringify(x)))}))}));
 return false;
}
function backup(label){
 if(!['stale','current'].includes(label))throw Error('archive label');
 const path='/tmp/ske_restore_'+label+'_'+suffix+'.dump',local=join(dir,label+'.dump');archives.push(path);
 const t=performance.now();
 pg('pg_dump',['-h','127.0.0.1','-U','postgres','-d','postgres','--format=custom','--file',path]);
 docker(['cp',container+':'+path,local]);
 const bytes=statSync(local).size;if(bytes<1||bytes>128*1024**2)throw Error('archive bound');
 const fingerprintValue=fingerprint('postgres');
 stats.backup[label]={bytes,sha256:sha(readFileSync(local)),elapsedMs:performance.now()-t,tables:fingerprintValue.tables,dataHash:fingerprintValue.dataHash,metadataHash:fingerprintValue.metadataHash};
 return {path,local,fingerprint:fingerprintValue};
}
function createDb(db){if(!/^ske_restore_(stale|current|interrupted)_[0-9a-f]{24}$/.test(db))throw Error('unsafe scratch DB');sql('postgres','create database '+db+' template template0;');created.push(db)}
function restore(db,archive){if(!created.includes(db))throw Error('unowned target');const t=performance.now();pg('pg_restore',['-h','127.0.0.1','-U','postgres','-d',db,'--exit-on-error','--single-transaction',archive]);return performance.now()-t}
try{
 floor.initialize();
 check(run("select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='knowledge' and t.tgname like 'restore_actor_%' and t.tgenabled='O';")==='20','all historical actor checks replaced by active write guards');
 await denied(()=>run("insert into knowledge.acquisition_jobs(principal,idempotency_key,canonical_key,source_id,rights_id,payload_hash,state) values('"+author+"','spoof-restore','science:spoof-restore:en-AU:global:general',"+literal(ids[0])+","+literal(rightsIds[0])+",repeat('a',64),'queued');",'ske_queue',queueActor),'queue cannot impersonate another principal after repair');
 await denied(()=>run("update knowledge.acquisition_jobs set principal="+literal(author)+" where principal='postgres';",'ske_queue'),'queue principal mutation denied after repair');

 await denied(()=>makeFloor().initialize(),'external floor cannot be reinitialised');
 const live=guarded();
 check((await live.sync()).state==='synced','external floor bootstrapped through actual core');
 check((await live.importOne(exactQ)).state==='staged'&&(await live.preview()).length===1,'signed original snapshot anchored externally');
 const staleAnchor=floor.read().anchor;
 const stale=backup('stale');
 check(staleAnchor.body.through===0,'stale backup predates withdrawal');
 check((await live.importOne(q2)).state==='staged','second snapshot anchored');
 run("insert into knowledge.source_rights_withdrawals(rights_id,reason) values("+literal(rightsIds[1])+",'Synthetic restore withdrawal');",'ske_rights');
 check((await live.sync()).state==='synced'&&(await live.preview()).length===0,'both records revoked before current backup');
 const latest=floor.read(),latestAnchor=latest.anchor;
 check(latestAnchor.body.serial>staleAnchor.body.serial&&latestAnchor.body.through===2,'external commitment includes both invalidations');
 const current=backup('current');
 const beforeStart=sql('postgres','select pg_postmaster_start_time()::text;');
 const rt=performance.now();docker(['restart','--time','10',container]);
 let ready=false;for(let i=0;i<40;i++){try{if(sql('postgres','select 1;')==='1'){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,250))}
 if(!ready)throw Error('restart readiness failed');
 stats.restartMs=performance.now()-rt;
 check(sql('postgres','select pg_postmaster_start_time()::text;')!==beforeStart,'actual PostgreSQL service restarted');
 check(sameFingerprint('postgres',current.fingerprint),'all knowledge table data and schema parity after restart');
 check(floor.read().anchor.body.stateHash===latestAnchor.body.stateHash,'external file survives database restart');
 // Restore two independent database copies with actual pg_restore; original remains unchanged.
 for(const db of names)createDb(db);
 stats.restore.staleMs=restore(names[0],stale.path);
 check(sameFingerprint(names[0],stale.fingerprint),'stale backup restored exact knowledge tables and policies');
 stats.restore.currentMs=restore(names[1],current.path);
 check(sameFingerprint(names[1],current.fingerprint),'current backup restored exact knowledge tables and policies');
 stats.relationCount=current.fingerprint.tables;
 const truncated=join(dir,'interrupted.dump'),truncatedPath='/tmp/ske_restore_interrupted_'+suffix+'.dump';archives.push(truncatedPath);
 const bytes=readFileSync(current.local);writeFileSync(truncated,bytes.subarray(0,Math.floor(bytes.length*.65)),{mode:0o600});
 docker(['cp',truncated,container+':'+truncatedPath]);
 const it=performance.now();await denied(()=>restore(names[2],truncatedPath),'interrupted archive restore fails');
 stats.restore.interruptedMs=performance.now()-it;
 check(sql(names[2],"select count(*) from pg_namespace where nspname='knowledge';")==='0','single-transaction restore leaves no partial schema');
 process.env.PGDATABASE=names[0];
 check(run("select count(*) from knowledge.source_rights_withdrawals where rights_id="+literal(rightsIds[1])+";")==='0','stale restore really lost withdrawal');
 check(run("select max(serial) from knowledge.doom_recovery_anchors where generation=13;")===String(staleAnchor.body.serial),'consumer and authority rolled back together');
 const st=performance.now(),staleConsumer=guarded();
 check((await staleConsumer.sync()).state==='held'&&(await staleConsumer.preview()).length===0,'independent external floor denies simultaneous database rollback');
 stats.staleDetectionMs=performance.now()-st;
 await denied(()=>floor.advanceEpoch(latest.epoch,staleAnchor),'stale backup cannot advance recovery epoch');
 check(staleConsumer.standalone()[0].id==='standalone-fixture','standalone survives stale restore hold');
 process.env.PGDATABASE=names[1];
 const recoveredReceipt=(await authority().read(nonce())).body.anchor;
 check(recoveredReceipt.body.stateHash===latestAnchor.body.stateHash,'restored current authority matches external floor');
 const advanced=floor.advanceEpoch(latest.epoch,recoveredReceipt);
 check(advanced.epoch===latest.epoch+1,'operator recovery epoch monotonic');
 await denied(()=>fence(latest.epoch).read(nonce()),'old epoch process fenced');
 const missingHistory={...durableStore,load:async()=>{const d=await durableStore.load();return {...d,snapshots:d.snapshots.slice(1)}}};
 const missing=wrapped(missingHistory,scopedService,fence());
 check((await missing.sync()).state==='held'&&(await missing.preview()).length===0,'missing restored anchored history held');
 const alteredHistory={...durableStore,load:async()=>{const d=await durableStore.load();d.pages[0].envelope.signature='0'.repeat(128);return d}};
 check((await wrapped(alteredHistory,scopedService,fence()).sync()).state==='held','altered restored checkpoint signature held');
 const recStart=performance.now(),restored=guarded();
 check((await restored.sync()).state==='synced'&&(await restored.preview()).length===0,'current restore independently reconciled with withdrawals suppressed');
 stats.recoveryMs=performance.now()-recStart;
 check(restored.standalone()[0].id==='standalone-fixture','standalone survives successful restore');
 check(run("select count(*) from knowledge.doom_snapshots where generation=13;")==='2','immutable snapshot history restored');
 check(run("select count(*) from knowledge.signed_reviewer_receipts r join knowledge.concept_versions v on v.id=r.version_id join knowledge.concepts c on c.id=v.concept_id where c.canonical_key like 'science:restore-%';")==='2','individual signed reviews restored');
 await denied(()=>run('select * from knowledge.doom_recovery_anchors;','ske_doom_store',actor),'restored consumer role denied authority table');
 await denied(()=>run('select * from knowledge.signed_reviewer_receipts;','anon'),'restored anonymous reviewer read denied');
 const badPath=join(dir,'tampered-floor.json'),bad=JSON.parse(readFileSync(floorPath,'utf8'));bad.body.epoch++;
 writeFileSync(badPath,JSON.stringify(bad),{mode:0o600});
 await denied(()=>makeFloor(badPath).read(),'altered external commitment signature rejected');
 await denied(()=>makeFloor(join(dir,'missing-floor.json')).read(),'missing external floor not silently recreated');
 check(floor.read().epoch===advanced.epoch&&floor.read().anchor.body.through===2,'reconciled external epoch and withdrawal floor retained');
}finally{
 process.env.PGDATABASE='postgres';
 for(const db of created.reverse())sql('postgres','drop database '+db+' with (force);');
 for(const archive of archives)docker(['exec',container,'rm','-f',archive]);
 rmSync(dir,{recursive:true,force:true});
 stats.cleanup=true;
}
console.log('SKE_RESTORE_RESULT '+JSON.stringify(stats));
console.log('SKE-TGS-003 GO 07 restore: '+count+' cases PASS');
