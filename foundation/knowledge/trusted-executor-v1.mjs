import {createHash,randomUUID} from 'node:crypto';
import {createFoundationGateway} from '../gateway/gateway-core-v1.mjs';
import {verifyRecoveryAnchor} from './durable-recovery-v1.mjs';
import {verifyIndividualReview} from './signed-review-v1.mjs';
// Trusted server configuration only. Caller cannot supply a connection, role or SQL route.
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9-]{36}$/.test(x)&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const hash=x=>createHash('sha256').update(JSON.stringify(x),'utf8').digest('hex');
const finite=x=>Number.isSafeInteger(x)&&x>=0;
const list=[
 ['ske_queue','acquisition.submit','select row_to_json(j) as result from knowledge.submit_acquisition($1,$2,$3::uuid,$4::uuid,$5) j',5],
 ['ske_queue','acquisition.claim','select row_to_json(j) as result from knowledge.claim_acquisition($1,$2) j',2],
 ['ske_queue','acquisition.recover','select knowledge.recover_acquisition($1) as result',1],
 ['ske_queue','acquisition.fail','select row_to_json(x) as result from knowledge.fail_acquisition($1::uuid,$2::uuid,$3) x',3],
 ['ske_queue','acquisition.complete','select row_to_json(x) as result from knowledge.complete_acquisition($1::uuid,$2::uuid,$3::jsonb) x',3],
 ['ske_queue','correction.submit','select row_to_json(j) as result from knowledge.submit_correction($1::uuid,$2,$3) j',3],
 ['ske_ingest','correction.request','select knowledge.request_correction($1::uuid,$2::uuid,$3::uuid,$4,$5::name,$6) as result',6],
 ['ske_ingest','revision.promote','select knowledge.promote_acquisition($1::uuid,$2::uuid) as result',2],
 ['ske_ingest','evidence.append','select knowledge.append_corroboration($1::uuid,$2,$3::uuid,$4,$5) as result',5],
 ['ske_review','review.load','select knowledge.durable_review_input($1::uuid) as result',1],
 ['ske_review','review.status','select knowledge.durable_status($1::uuid) as result',1],
 ['ske_review','review.persist','select row_to_json(x) as result from knowledge.persist_review($1::uuid,$2,$3,$4,$5,$6,$7) x',7],
 ['ske_review','review.body','select knowledge.signed_review_body($1::uuid,$2) as result',2],
 ['ske_review','review.seal','select knowledge.seal_reviewer_receipt($1::uuid,$2,$3::jsonb) as result',3],
 ['ske_review','pin.issue','select knowledge.pin_revision($1,$2,$3::uuid,$4) as result',4],
 ['ske_graph_admin','key.issue','select knowledge.issue_reviewer_key($1,$2::name,$3,$4,$5,$6) as result',6],
 ['ske_revoke','key.withdraw','select knowledge.withdraw_reviewer_key($1,$2) as result',2],
 ['ske_graph','gateway.nonce','select knowledge.consume_gateway_nonce($1,$2,$3,$4,$5) as result',5],
 ['ske_graph','graph.bundle','select knowledge.graph_bundle($1,$2,$3,$4,$5,$6,$7) as result',7],
 ['ske_graph','revocation.expose','select knowledge.register_revocation_exposure($1,$2,$3,$4) as result',4],
 ['ske_graph','revocation.page','select knowledge.revocation_page($1,$2,$3,$4) as result',4],
 ['ske_graph','revocation.ack','select knowledge.ack_revocations($1,$2,$3) as result',3],
 ['ske_graph','revocation.page-v2','select knowledge.revocation_page_v2($1,$2,$3,$4,$5) as result',5],
 ['ske_graph','revocation.compact','select knowledge.compact_revocations($1,$2,$3) as result',3],
 ['ske_graph','nonce.archive','select knowledge.archive_nonces($1,$2,$3) as result',3],
 ['ske_graph','recovery.load','select knowledge.recovery_anchor_load($1,$2) as result',2],
 ['ske_graph','recovery.commit','select knowledge.recovery_anchor_commit($1,$2,$3::jsonb) as result',3],
 ['ske_doom_store','snapshot.compact','select knowledge.compact_doom_history($1,$2) as result',2],
 ['ske_doom_store','snapshot.load','select knowledge.doom_store_load($1) as result',1],
 ['ske_doom_store','snapshot.page','select knowledge.doom_commit_page($1,$2,$3::jsonb) as result',3],
 ['ske_doom_store','snapshot.ack','select knowledge.doom_commit_ack($1,$2::uuid,$3::jsonb) as result',3],
 ['ske_doom_store','snapshot.stage','select knowledge.doom_stage_snapshot($1,$2,$3,$4,$5,$6) as result',6]
];
export const executorContracts=Object.freeze(list.map(([role,operation,sql,arity])=>Object.freeze({role,operation,sql,arity})));
const bySql=new Map(executorContracts.map(x=>[x.sql,x]));
const admitSql='select knowledge.admit_executor($1::uuid,$2::uuid,$3,$4,$5::uuid,$6::uuid,$7::uuid,$8::uuid,$9,$10) as result';
const finishSql='select knowledge.finish_executor($1::uuid,$2,$3) as result';
const one=r=>r?.rows?.length===1?r.rows[0].result:null;
function expectedReview(b){return {revisionId:b.revisionId,contentHash:b.contentHash,evidenceHash:b.evidenceHash,validUntil:b.validUntil}}
export function createTrustedExecutor({query,role,principal,authContext,adapters,resolveGrant,reviewerTrust,transferTrust,recoveryTrust=null,clock=Date.now}){
 if(typeof query!=='function'||typeof resolveGrant!=='function'||!principal||!uuid(principal.shineId)||!uuid(principal.sessionId)||!uuid(principal.credentialId)||typeof principal.appId!=='string'||typeof principal.dbPrincipal!=='string'||!executorContracts.some(x=>x.role===role))throw Error('invalid executor configuration');
 const p=Object.freeze({...principal});
 const identity=async()=>{
  const a=await adapters.verifyAppCaller({authContext,claimedAppId:p.appId});
  const i=await adapters.verifyIdentity({authContext,claimedAppId:p.appId});
  return a?.appId===p.appId&&a.credentialId===p.credentialId&&i?.shineId===p.shineId&&i.sessionId===p.sessionId;
 };
 const reviewOk=e=>e?.body&&verifyIndividualReview(e,expectedReview(e.body),reviewerTrust,clock());
 async function authorise(op){
  if(!await identity())throw Error('identity denied');
  const trace=randomUUID(),scope='knowledge.executor.'+op+'.v1';
  const gateway=createFoundationGateway({adapters:{...adapters,
   verifyAppCaller:async args=>{const a=await adapters.verifyAppCaller(args);return a?.credentialId===p.credentialId?a:null},
   verifyIdentity:async args=>{const i=await adapters.verifyIdentity(args);return i?.shineId===p.shineId&&i.sessionId===p.sessionId?i:null},
   evaluateDependencyAdmission:async args=>{const a=await adapters.evaluateDependencyAdmission(args);return a?.admissionState==='admit'?a:{...a,admissionState:'deny'}},
   writeAuditEvent:async e=>{if(await adapters.writeAuditEvent(e)===false)throw Error('audit denied')}
  },clock:()=>new Date(clock()).toISOString()});
  const r=await gateway({authContext,envelope:{gatewayRequest:'shine-foundation/gateway-request-v2',schemaVersion:'2.0.0',operation:'access.evaluate',traceId:trace,permission:{requestId:randomUUID(),appId:p.appId,scope,purpose:'knowledge.synthetic-operation',resourceCategory:'knowledge.synthetic-public',requestedAt:new Date(clock()).toISOString()}}});
  if(r.status!=='allowed')throw Error('Foundation admission denied');return trace;
 }
 return async function execute(sql,params){
  const spec=bySql.get(sql);
  if(!spec||spec.role!==role||!Array.isArray(params)||params.length!==spec.arity||params.some(v=>v!==null&&!['string','number','boolean'].includes(typeof v)||typeof v==='number'&&!Number.isFinite(v))||Buffer.byteLength(JSON.stringify(params))>70000)throw Error('executor operation denied');
  const args=Object.freeze([...params]),op=spec.operation;
  if(op==='acquisition.submit'&&args[4]!==0||op==='correction.submit'&&args[2]!==0)throw Error('zero budget required');
  if(role==='ske_graph'&&(args[0]!==p.app||args[1]!==p.generation)||role==='ske_doom_store'&&args[0]!==p.generation||op==='pin.issue'&&(args[0]!==p.app||args[1]!==p.generation)||op==='correction.request'&&args[4]!==p.queuePrincipal)throw Error('executor scope denied');
  if(op==='key.issue'&&(!finite(args[2])||args[2]<1||!hex(args[3])||!finite(args[4])||!finite(args[5])||args[5]<=args[4]))throw Error('invalid key contract');
  if(op==='recovery.commit'&&!verifyRecoveryAnchor(JSON.parse(args[2]),{generation:p.generation,principal:p.dbPrincipal,trust:recoveryTrust}))throw Error('recovery signature denied');
  if(op==='review.seal'){const e=JSON.parse(args[2]);if(e?.body?.versionId!==args[0]||e?.body?.keyId!==args[1]||e?.body?.reviewer!==p.dbPrincipal||!reviewOk(e))throw Error('review signature denied')}
  if(op==='snapshot.stage'){
   const s=JSON.parse(args[4]);
   if(s?.generation!==p.generation||s?.synthetic!==true||s?.publishable!==false||!s.signedTransfer||!verifyIndividualReview(s.reviewerReceipt,s.signedTransfer,reviewerTrust,clock())||!transferTrust||!transferTrust(s.signedTransfer)||typeof s.evidenceJson!=='string'||s.canonicalKey!==args[1]||s.revisionId!==args[2]||s.previousRevision!==args[3]||s.signedTransfer.canonicalKey!==s.canonicalKey||s.signedTransfer.revisionId!==s.revisionId||createHash('sha256').update(args[4],'utf8').digest('hex')!==args[5])throw Error('snapshot signature denied');
   if(createHash('sha256').update(s.evidenceJson,'utf8').digest('hex')!==s.signedTransfer.evidenceHash)throw Error('snapshot evidence denied');
  }
  const trace=await authorise(op),grant=await resolveGrant({principal:p,role,operation:op});
  if(!grant||!uuid(grant.id)||grant.principal!==p.dbPrincipal||grant.role!==role||grant.operation!==op||grant.shineId!==p.shineId||grant.sessionId!==p.sessionId||grant.credentialId!==p.credentialId||grant.appId!==p.appId||grant.active!==true||!finite(grant.generation)||grant.generation<1||!finite(grant.validUntil)||grant.validUntil<=clock())throw Error('executor grant denied');
  const requestId=randomUUID();
  if(one(await query(admitSql,[grant.id,requestId,op,hash(args),trace,p.shineId,p.sessionId,p.credentialId,p.appId,grant.generation]))!==true)throw Error('durable admission denied');
  let result;
  try{
   result=await query(spec.sql,args);
   if(!result||!Array.isArray(result.rows)||Buffer.byteLength(JSON.stringify(result.rows))>64000000)throw Error('invalid executor result');
   if(op==='graph.bundle'){
    const b=one(result);
    if(b&&(!Array.isArray(b.pins)||b.pins.some(x=>!verifyIndividualReview(x.reviewerReceipt,{versionId:x.pin.version_id,revisionId:x.reviewerReceipt?.body?.revisionId,contentHash:x.pin.content_hash,evidenceHash:x.pin.evidence_hash,receiptId:x.pin.receipt_id,attestationHash:x.pin.attestation_hash,validUntil:x.pin.valid_until_ms},reviewerTrust,clock()))))throw Error('graph signature denied');
   }
   await authorise(op);
   if(one(await query(finishSql,[requestId,'completed',hash(result.rows)]))!==true)throw Error('durable outcome denied');
   return result;
  }catch(e){
   try{await query(finishSql,[requestId,result?'withheld':'failed',null])}catch{}
   throw e;
  }
 };
}
