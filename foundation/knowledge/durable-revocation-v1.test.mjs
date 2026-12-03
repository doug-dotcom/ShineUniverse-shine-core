import {createDurableRevocationService,createRevocationGuard} from './durable-revocation-v1.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {generateKeyPairSync} from 'node:crypto';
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
const author='ske_rev_fixture_author',reviewer='ske_rev_fixture_reviewer';
run('create role '+author+' nologin; create role '+reviewer+' nologin; grant ske_ingest,ske_review to '+author+'; grant ske_review to '+reviewer+';');
const ids=['00000000-0000-4000-8000-000000000401','00000000-0000-4000-8000-000000000402'];
const rightsIds=['00000000-0000-4000-8000-000000000411','00000000-0000-4000-8000-000000000412'];
const uris=['https://example.invalid/rev-original','https://example.invalid/rev-support'];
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

const a=await approved('rev-a'),b=await approved('rev-b'),c=await approved('rev-c'),hidden=await approved('rev-hidden');
run('create role ske_rev_fixture_doom nologin; create role ske_rev_fixture_ai nologin; grant ske_graph to ske_rev_fixture_doom,ske_rev_fixture_ai;');
const until=Date.now()+300000;
const grant=(app,g,actor,active=true)=>run("insert into knowledge.graph_app_grants(app,generation,principal,active,valid_until_ms) values("+[literal(app),g,literal(actor),String(active),until].join(',')+");",'ske_graph_admin');
grant('doom',3,'ske_rev_fixture_doom');grant('shine-ai',2,'ske_rev_fixture_ai');
const pin=(app,g,v)=>run('select knowledge.pin_revision('+[literal(app),g,literal(v),until].join(',')+');','ske_review',reviewer);
const pa=pin('doom',3,a.version),pb=pin('doom',3,b.version),ph=pin('doom',3,hidden.version),pc=pin('shine-ai',2,c.version);
const edge=run('select knowledge.review_edge('+["'doom'",3,literal(pa),literal(pb),"'related'","'Editorial relation'",until].join(',')+');','ske_review',reviewer);
const transfer=generateKeyPairSync('ed25519'),signing=generateKeyPairSync('ed25519');
const makeService=(app='doom',generation=3,actor='ske_rev_fixture_doom')=>{
 const query=bridge('ske_graph',actor);
 const graph=createDurableGraphAdapter({query,app,generation,audit:()=>true,transferIssuer:{keyId:'transfer-fixture',privateKey:transfer.privateKey}});
 return createDurableRevocationService({query,graph,app,generation,issuer:{keyId:'checkpoint-fixture',privateKey:signing.privateKey}});
};
const base={scope:'public',synthetic:true,modelBudget:0,embeddingBudget:0,context:{locale:'en-AU',jurisdiction:'global',units:'metric',audience:'public',profile:'general'},maxContextBytes:16384,policyGeneration:3};
const exactQ=x=>({...base,canonicalKey:x.canonicalKey,revisionId:persistentRevisionId(x.version,x.hash),contentHash:x.hash});
let timeOffset=0;
const makeGuard=(service=makeService(),trust=signing.publicKey)=>createRevocationGuard({service,generation:3,checkpointTrust:{keyId:'checkpoint-fixture',publicKey:trust},transferTrust:{keyId:'transfer-fixture',publicKey:transfer.publicKey},clock:()=>Date.now()+timeOffset,existingCards:[{id:'existing-doom-card'}]});
const g=makeGuard();
check((await g.importOne(exactQ(a))).state==='staged','signed retrieval registered and staged');
check((await g.importOne(exactQ(b))).state==='staged','second signed revision staged');
check(g.preview().length===2,'fresh checkpoint allows synthetic preview');
check((await g.importOne(exactQ(a))).state==='duplicate','duplicate import idempotent');
const service=makeService(),tr=await service.retrieve('traverse',{...exactQ(a),depth:2,limit:20});
check(tr.state==='ok'&&tr.edges.length===1,'reviewed edge delivery registered');
const edgeHash=tr.edges[0].reviewReceipt;
const nonce='a'.repeat(64);
check((await makeService('doom',3,'ske_rev_fixture_ai').page({after:0,limit:20,nonce})).state==='unavailable','other app principal cannot poll');
check((await service.page({after:1,limit:20,nonce})).state==='unavailable','undelivered sequence cannot be skipped');
check((await service.ack({sequence:1,nonce})).state==='unavailable','undelivered acknowledgement denied');
check((await service.page({after:0,limit:21,nonce})).state==='unavailable','bounded feed');
let replay;
const capture={...service,page:async q=>{replay=await service.page(q);return replay}};
check((await makeGuard(capture).sync()).state==='synced','capture valid signed page');
check((await makeGuard({...service,page:async()=>replay}).sync()).state==='held','nonce replay denied');
check((await makeGuard({...service,page:async q=>{const r=await service.page(q);return {...r,payload:{...r.payload,checkpointUntil:r.payload.checkpointUntil+10000}}}}).sync()).state==='held','forged checkpoint denied');
check((await makeGuard(service,generateKeyPairSync('ed25519').publicKey).sync()).state==='held','wrong checkpoint key denied');
check((await makeGuard({...service,ack:async()=>({state:'unavailable'})}).sync()).state==='held','ack failure holds');
const before=Number(run('select coalesce(max(sequence),0) from knowledge.revocation_outbox;'));
const asyncRun=promisify(execFile);
const tx1="set role ske_revoke; begin; insert into knowledge.edge_withdrawals(edge_id,reason) values("+literal(edge)+",'Synthetic edge removal'); select pg_sleep(1.5); commit;";
const tx2="set role ske_revoke; begin; insert into knowledge.revocation_events(version_id,reason) values("+literal(hidden.version)+",'withdrawn'); commit;";
const runTx=sql=>asyncRun('psql',[...args,'-c',sql],{encoding:'utf8',timeout:15000,maxBuffer:1024*1024});
const first=runTx(tx1);
let locked=false;
for(let i=0;i<20;i++){if(run("select exists(select 1 from pg_locks where locktype='advisory' and objid=74004 and granted);")==='t'){locked=true;break}await new Promise(r=>setTimeout(r,20))}
check(locked,'first mutation holds transaction ordering lock');
check(run('select pg_try_advisory_xact_lock(74004::bigint);')==='f','competing connection cannot bypass lock');
await Promise.all([first,runTx(tx2)]);
const journal=row('select json_agg(j order by sequence) from knowledge.revocation_outbox j where sequence>'+before+';');
check(journal.length===2&&journal[0].sequence<journal[1].sequence&&journal[0].kind==='edge'&&journal[1].kind==='revision','competing mutation transactions recorded ordered outbox');
const committed=Number(run('select count(*) from knowledge.revocation_outbox;'));
run("begin; insert into knowledge.revocation_events(version_id,reason) values("+literal(a.version)+",'withdrawn'); rollback;",'ske_revoke');
check(Number(run('select count(*) from knowledge.revocation_outbox;'))===committed,'rolled back mutation leaves no committed journal event');
check((await g.sync()).state==='synced'&&g.state().withdrawnEdges.includes(edgeHash),'edge withdrawal delivered without revoking unrelated revision');
check(g.preview().length===2,'edge withdrawal does not erase knowledge');
check(!g.state().revoked.includes(persistentRevisionId(hidden.version,hidden.hash)),'undelivered revision not leaked');
const afterEdge=g.state().through;
check((await service.ack({sequence:afterEdge,nonce})).payload.acknowledged===afterEdge,'duplicate acknowledgement idempotent');
run("insert into knowledge.source_rights_withdrawals(rights_id,reason) values("+literal(rightsIds[1])+",'Synthetic rights withdrawal');",'ske_rights');
check((await g.sync()).state==='synced'&&g.preview().length===0,'source withdrawal suppresses both cached revisions');
check(g.state().revoked.length===2,'only delivered revisions revoked');
const restarted=makeGuard();
check((await restarted.sync()).state==='synced'&&restarted.state().through===g.state().through&&restarted.state().revoked.length===2,'fresh consumer replays durable feed after ack');
const missed=await service.page({after:0,limit:1,nonce});
check(missed.payload.events.length===1&&missed.payload.checkpointUntil===null,'partial page cannot issue checkpoint');
check((await g.importOne(exactQ(a))).state==='held','withdrawn revision cannot reimport');
timeOffset=61000;check(restarted.preview().length===0&&(await restarted.sync()).state==='held','stale checkpoint held');timeOffset=0;
grant('doom',4,'ske_rev_fixture_doom',false);
check((await makeGuard().sync()).state==='held','superseded policy cannot renew checkpoint');
check(g.standalone()[0].id==='existing-doom-card','standalone Doom remains available');
await denied(()=>run('select * from knowledge.revocation_deliveries;','anon'),'anonymous feed denied');
await denied(()=>run('select * from knowledge.revocation_outbox;','ske_graph'),'app executor cannot read raw mutation journal');
check(run("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='knowledge' and c.relname in ('revocation_outbox','revocation_streams','revocation_exposures','revocation_deliveries') and c.relrowsecurity and c.relforcerowsecurity;")==='4','four revocation tables forced RLS');
console.log('SKE-TGS-002 GO 06 durable revocation: '+count+' cases PASS');
