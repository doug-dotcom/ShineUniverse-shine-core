// Offline durable review adapter. The executor must bind each call to the trusted database session.
// No production connections or credentials are created here.
import {createVerificationEngine,canonicalDigest} from './verification-v1.mjs';
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const valid=x=>{if(!uuid(x))throw Error('invalid persistent identifier');return x};
export function createDurableVerificationAdapter({ingestQuery,reviewQuery}){
 if(typeof ingestQuery!=='function'||typeof reviewQuery!=='function')throw Error('trusted separated executors required');
 async function one(query,sql,params){const r=await query(sql,params);if(!Array.isArray(r?.rows)||r.rows.length!==1)throw Error('invalid response');return r.rows[0].result}
 async function load(version){const b=await one(reviewQuery,'select knowledge.durable_review_input($1::uuid) as result',[valid(version)]);if(!b||b.versionId!==version||!b.candidate||!b.evidenceJson||!b.rights||!Number.isSafeInteger(b.nowMs))throw Error('review input unavailable');return b}
 return Object.freeze({
  promote:(candidate,previous=null)=>one(ingestQuery,'select knowledge.promote_acquisition($1::uuid,$2::uuid) as result',[valid(candidate),previous===null?null:valid(previous)]),
  append:(version,ordinal,rights,locator,stance='support')=>{if(!Number.isInteger(ordinal)||ordinal<0||ordinal>7||typeof locator!=='string'||!locator.trim()||locator.length>1000||!['support','contradict'].includes(stance))throw Error('invalid evidence request');return one(ingestQuery,'select knowledge.append_corroboration($1::uuid,$2,$3::uuid,$4,$5) as result',[valid(version),ordinal,valid(rights),locator,stance])},
  load,
  status:version=>one(reviewQuery,'select knowledge.durable_status($1::uuid) as result',[valid(version)]),
  async review(version,{decision='approve',reason,summarySupported,atomicClaims}){
   if(!['approve','reject'].includes(decision)||typeof reason!=='string'||!reason.trim()||reason.length>1900||typeof summarySupported!=='boolean'||typeof atomicClaims!=='boolean')throw Error('invalid review');
   const b=await load(version);
   if(b.author===b.reviewer)throw Error('self review denied');
   const rows=JSON.parse(b.evidenceJson),evidenceHash=canonicalDigest(b.evidenceJson);
   const engine=createVerificationEngine({readStaged:()=>({jobState:'staged',author:'ske-synthetic-ingest',candidate:b.candidate}),rights:new Map(Object.entries(b.rights)),evidence:new Map([[b.contentHash,rows]]),reviewers:new Map([[b.reviewer,{synthetic:true,role:'ske_review',active:true}]]),clock:()=>b.nowMs});
   const r=engine.register(version);
   if(r.contentHash!==b.contentHash)throw Error('persisted candidate hash mismatch');
   const assessed=engine.review(r.id,b.reviewer,{decision,reason,summarySupported,atomicClaims});
   const approved=assessed.decision==='synthetic-approved';
   if(approved&&assessed.evidenceHash!==evidenceHash)throw Error('evidence byte mismatch');
   // The SQL UUID and JS fixture revision identifier are distinct; only content/evidence digests are shared here.
   const result=await one(reviewQuery,'select row_to_json(x) as result from knowledge.persist_review($1::uuid,$2,$3,$4,$5,$6,$7) x',[version,b.contentHash,evidenceHash,approved?'approve':'reject',reason,summarySupported,atomicClaims]);
   return {result,assessment:assessed,synthetic:true,publishable:false};
  }
 });
}
