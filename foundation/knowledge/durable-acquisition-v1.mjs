// Offline queue adapter. Inject a trusted parameterised PostgreSQL executor; no network client or runtime registration.
import {createAcquisitionEngine} from './acquisition-v1.mjs';
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const key=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9-]{0,79}$/.test(x);
const canon=x=>typeof x==='string'&&/^[a-z0-9-]{1,80}:[a-z0-9-]{1,80}:en-AU:global:general$/.test(x);
export function createDurableAcquisitionAdapter({query}){
 if(typeof query!=='function')throw Error('trusted query adapter required');
 async function rows(sql,args){const r=await query(sql,args);if(!Array.isArray(r?.rows))throw Error('invalid query response');return r.rows.map(x=>x.result)}
 async function one(sql,args){const r=await rows(sql,args);if(r.length!==1)throw Error('unexpected queue response');return r[0]}
 const lease=j=>{if(!uuid(j?.id)||!uuid(j?.lease_token))throw Error('invalid lease');return [j.id,j.lease_token]};
 return Object.freeze({
  submit:async({idempotencyKey,canonicalKey,sourceId,rightsId,paidBudget=0})=>{if(!key(idempotencyKey)||!canon(canonicalKey)||!uuid(sourceId)||!uuid(rightsId)||paidBudget!==0)throw Error('invalid submission');return one('select row_to_json(j) as result from knowledge.submit_acquisition($1,$2,$3::uuid,$4::uuid,$5) j',[idempotencyKey,canonicalKey,sourceId,rightsId,paidBudget])},
  claim:async(limit=1,seconds=30)=>{if(!Number.isInteger(limit)||limit<1||limit>20||!Number.isInteger(seconds)||seconds<1||seconds>60)throw Error('invalid claim bound');return rows('select row_to_json(j) as result from knowledge.claim_acquisition($1,$2) j',[limit,seconds])},
  recover:async(limit=20)=>{if(!Number.isInteger(limit)||limit<1||limit>20)throw Error('invalid recovery bound');return one('select knowledge.recover_acquisition($1) as result',[limit])},
  fail:async(j,retry)=>{if(typeof retry!=='boolean')throw Error('invalid retry');return one('select row_to_json(x) as result from knowledge.fail_acquisition($1::uuid,$2::uuid,$3) x',[...lease(j),retry])},
  complete:async(j,p)=>{if(!p||p.synthetic!==true||p.verified!==false||p.publishable!==false||p.state!=='proposed'||p.canonicalKey!==j.canonical_key)throw Error('invalid candidate');return one('select row_to_json(x) as result from knowledge.complete_acquisition($1::uuid,$2::uuid,$3::jsonb) x',[...lease(j),JSON.stringify(p)])}
 });
}
// Fixture worker reuses actual acquisition stage; no live source or AI adapter.
export async function processSyntheticLease({adapter,job,rights,fixtures,clock,assetUri}){
 const parts=job.canonical_key.split(':');
 if(parts.length!==5||!canon(job.canonical_key)||!uuid(job.rights_id)||!/^https:\/\/example\.invalid\/[a-z0-9/-]{1,160}$/.test(assetUri))throw Error('invalid synthetic lease');
 if(!Number.isInteger(job.attempts)||job.attempts<1||job.attempts>3)throw Error('invalid durable attempt');
 const f=fixtures.get(assetUri),localFixtures=new Map(fixtures);
 if(f&&Number.isInteger(f.transientFailures))localFixtures.set(assetUri,{...f,transientFailures:f.transientFailures>=job.attempts?1:0});
 const a=createAcquisitionEngine({rights,fixtures:localFixtures,clock});
 const submitted=a.submit({assetUri,conceptKey:parts[1],dataClass:'synthetic-public',domain:parts[0],idempotencyKey:'durable-fixture',locale:'en-AU',paidBudget:0,rightsId:job.rights_id});
 if(submitted.state==='quarantined')return adapter.fail(job,false);
 const result=a.run(submitted.id);
 if(result.state==='retry')return adapter.fail(job,true);
 if(result.state!=='staged')return adapter.fail(job,false);
 return adapter.complete(job,a.getCandidate(result.candidateKey));
}
