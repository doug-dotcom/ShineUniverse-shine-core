import {execFileSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {performance} from 'node:perf_hooks';
import {generateKeyPairSync} from 'node:crypto';
import {createDurableRevocationService,createRevocationGuard} from './durable-revocation-v1.mjs';
// Bounded, simplified scalability fixture. NOT complete verified knowledge or a hosted load test.
if(process.env.SKE_DISPOSABLE_POSTGRES!=='1'||process.env.PGHOST!=='localhost'||process.env.PGDATABASE!=='postgres'||process.env.PGUSER!=='postgres'||process.env.GITHUB_ACTIONS!=='true')throw Error('disposable CI PostgreSQL required');
const args=['-X','-qAt','-v','ON_ERROR_STOP=1'];
const opts={encoding:'utf8',timeout:35000,maxBuffer:2*1024*1024};
const run=sql=>execFileSync('psql',args,{...opts,input:"set statement_timeout='30s'; set lock_timeout='5s';\n"+sql}).trim();
const parse=sql=>JSON.parse(run(sql));
const now=()=>performance.now();
const stats=xs=>{const a=[...xs].sort((x,y)=>x-y);return {samples:a.length,p50Ms:a[Math.ceil(a.length*.5)-1],p95Ms:a[Math.ceil(a.length*.95)-1],maxMs:a.at(-1)}};
const free=()=>Number(execFileSync('df',['-Pk','.'],{encoding:'utf8'}).trim().split('\n').at(-1).trim().split(/\s+/)[3])*1024;
const cap=768*1024*1024,minFree=4*1024*1024*1024,started=now();
const base=Number(run('select pg_database_size(current_database());'));
const out={contract:'ske-benchmark-v1',fixture:'simplified-unlogged-canonical-pin',environment:parse("select json_build_object('postgres',current_setting('server_version'),'sharedBuffers',current_setting('shared_buffers'),'maxConnections',current_setting('max_connections'));"),baselineBytes:base,capBytes:cap,minimumRunnerFreeBytes:minFree,stages:[],actualCheckpoint:null,stopReason:null};
function size(){return parse("select json_build_object('totalBytes',sum(pg_total_relation_size(c.oid)),'indexBytes',sum(pg_indexes_size(c.oid)),'heapBytes',sum(pg_relation_size(c.oid))) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='ske_bench_go09' and c.relkind='r';")}
const explain=sql=>parse('explain (analyze,buffers,format json) '+sql+';')[0];
function nodes(p){return [p['Node Type'],...(p.Plans??[]).flatMap(nodes)]}
const exactSql=n=>"select c.summary,p.evidence_hash from ske_bench_go09.concepts c join ske_bench_go09.pins p on p.concept_id=c.id where c.canonical_key='science:fixture-"+n+":en-AU:global:general' and p.app='doom' and p.generation=1 and p.eligible";
const domainSql="select c.canonical_key from ske_bench_go09.concepts c join ske_bench_go09.pins p on p.concept_id=c.id where c.domain=7 and p.app='doom' and p.generation=1 and p.eligible order by c.canonical_key limit 20";
const asyncRun=promisify(execFile);
let created=false;
try{
 if(!Number.isFinite(free())||free()<minFree)out.stopReason='runner-free-space';
 else{
 run("create schema ske_bench_go09; revoke all on schema ske_bench_go09 from public; create unlogged table ske_bench_go09.concepts(id bigint primary key,domain int not null,canonical_key text not null unique,summary text not null,content_hash text not null); create index bench_domain_key on ske_bench_go09.concepts(domain,canonical_key); create unlogged table ske_bench_go09.pins(concept_id bigint not null references ske_bench_go09.concepts,app text not null,generation int not null,evidence_hash text not null,eligible boolean not null,primary key(app,generation,concept_id));");created=true;
 let previous=0,bytesPer=750;
 for(const n of [5000,50000,200000,1000000]){
  if(now()-started>105000){out.stopReason='wall-budget';break}
  if(free()<minFree||n*bytesPer*1.25>cap){out.stopReason='projected-storage-bound';break}
  const t=now();
  run("insert into ske_bench_go09.concepts select i,i%20,'science:fixture-'||i||':en-AU:global:general',md5(i::text)||md5('a'||i)||md5('b'||i)||md5('c'||i)||md5('d'||i)||md5('e'||i),encode(sha256(convert_to(i::text,'UTF8')),'hex') from generate_series("+(previous+1)+","+n+") i; insert into ske_bench_go09.pins select i,'doom',1,encode(sha256(convert_to('evidence-'||i,'UTF8')),'hex'),true from generate_series("+(previous+1)+","+n+") i; analyze ske_bench_go09.concepts; analyze ske_bench_go09.pins;");
  const ingestMs=now()-t,storage=size();
  if(Number(run('select count(*) from ske_bench_go09.concepts;'))!==n||Number(run('select count(*) from ske_bench_go09.pins;'))!==n)throw Error('fixture count mismatch');
  bytesPer=storage.totalBytes/n;
  if(storage.totalBytes>cap||Number(run('select pg_database_size(current_database());'))-base>cap){out.stopReason='measured-storage-bound';break}
  const exact=[],domain=[];let ep,dp;
  for(let i=0;i<5;i++){ep=explain(exactSql(Math.floor(n*(i+1)/6)));dp=explain(domainSql);if(ep.Plan['Actual Rows']!==1||dp.Plan['Actual Rows']!==20)throw Error('unexpected result count');exact.push(ep['Execution Time']);domain.push(dp['Execution Time']);}
  const cstart=now();
  const clients=await Promise.all([1,2,3,4].map(async c=>{
   const t=now();const q="set statement_timeout='30s'; select sum(length(c.summary)+length(p.evidence_hash)) from generate_series(1,30) s join ske_bench_go09.concepts c on c.id=1+((s*7919+"+c+"*103)%"+n+") join ske_bench_go09.pins p on p.concept_id=c.id and p.app='doom' and p.generation=1 and p.eligible;";
   const r=await asyncRun('psql',[...args,'-c',q],opts);if(Number(r.stdout.trim())!==30*256)throw Error('concurrent read mismatch');return now()-t;
  }));
  const stage={records:n,newRecords:n-previous,storage,bytesPerRecord:bytesPer,ingestAndAnalyzeMs:ingestMs,exact:stats(exact),domain:stats(domain),exactPlan:nodes(ep.Plan),domainPlan:nodes(dp.Plan),concurrency:{clients:4,lookupsPerClient:30,totalMs:now()-cstart,clientMs:stats(clients)}};
  out.stages.push(stage);console.log('SKE_BENCH_STAGE '+JSON.stringify(stage));previous=n;
 }
 if(previous===1000000)out.stopReason='completed-targets';
 }
 // Actual GO 08 fixture remains in this same disposable DB. Exercise its existing scoped feed/ack, not a mock at scale.
 const keys=generateKeyPairSync('ed25519');
 const literal=x=>typeof x==='number'?String(x):"'"+String(x).replaceAll("'","''")+"'";
 const query=async(sql,params)=>{
  const q=sql.replace(/\$(\d+)/g,(_,n)=>literal(params[Number(n)-1]));
  const r=run("set session authorization ske_doom_fixture_doom; set role ske_graph; select row_to_json(q) from ("+q+") q;");
  return {rows:r?r.split('\n').map(JSON.parse):[]};
 };
 const svc=createDurableRevocationService({query,graph:{call:async()=>({state:'unavailable'})},app:'doom',generation:6,issuer:{keyId:'benchmark-fixture',privateKey:keys.privateKey}});
 const syncTimes=[];
 for(let i=0;i<5;i++){const guard=createRevocationGuard({service:svc,generation:6,checkpointTrust:{keyId:'benchmark-fixture',publicKey:keys.publicKey},clock:Date.now});const t=now();const r=await guard.sync();if(r.state!=='synced')throw Error('actual checkpoint fixture unavailable');syncTimes.push(now()-t);}
 const exposures=Number(run("select count(*) from knowledge.revocation_exposures where app='doom' and generation=6;"));
 const deliveries=Number(run("select count(*) from knowledge.revocation_deliveries where app='doom' and generation=6;"));
 out.actualCheckpoint={scope:'actual GO08 fixture; fresh consumer replay plus signed page/ack; includes psql process overhead',exposures,deliveries,...stats(syncTimes)};
}finally{if(created)run('drop schema ske_bench_go09 cascade;')}
console.log('SKE_BENCH_RESULT '+JSON.stringify(out));
if(!out.stages.length)console.log('SKE benchmark scale skipped by resource guard');
