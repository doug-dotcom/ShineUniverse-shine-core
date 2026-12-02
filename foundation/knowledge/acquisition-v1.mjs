// Offline synthetic candidate only; no runtime registration.
export function createAcquisitionEngine({rights,fixtures,clock}){
 const jobs=new Map(),candidates=new Map(),fingerprints=new Map();
 const principal="ske-synthetic-ingest", maxBatch=20,maxAttempts=3;
 const copy=x=>JSON.parse(JSON.stringify(x));
 const bounded=(x,n)=>typeof x==="string"&&x.trim().length>0&&x.length<=n;
 const key=x=>typeof x==="string"&&/^[a-z0-9][a-z0-9-]{0,79}$/.test(x);
 const norm=x=>x.normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
 const safeAsset=x=>typeof x==="string"&&/^https:\/\/example\.invalid\/[a-z0-9/-]{1,160}$/.test(x);
 const positive=new Set(["cc0","cc-by","public-domain","written-permission","original"]);
 function request(x){
  if(!x||typeof x!=="object"||Array.isArray(x)||Object.keys(x).sort().join(",")!=="assetUri,conceptKey,dataClass,domain,idempotencyKey,locale,paidBudget,rightsId"||
    !key(x.idempotencyKey)||!key(x.domain)||!key(x.conceptKey)||!key(x.rightsId)||x.locale!=="en-AU"||x.dataClass!=="synthetic-public"||x.paidBudget!==0||!safeAsset(x.assetUri))throw new Error("invalid-request");
  return {assetUri:x.assetUri,conceptKey:x.conceptKey,dataClass:x.dataClass,domain:x.domain,idempotencyKey:x.idempotencyKey,locale:x.locale,paidBudget:0,rightsId:x.rightsId};
 }
 function admitted(x){
  const a=rights.get(x.rightsId), now=clock();
  return Number.isFinite(now)&&!!a&&a.synthetic===true&&a.assetUri===x.assetUri&&a.disposition==="approved"&&a.withdrawn===false&&a.territory==="global"&&
   ["primary","peer_reviewed","institutional"].includes(a.reliability)&&positive.has(a.licenceClass)&&["commercial","acquisition","adaptation","redistribution","thirdPartyCleared","attributionChecked"].every(k=>a[k]===true)&&
   bounded(a.attribution,2000)&&typeof a.proofHash==="string"&&/^[0-9a-f]{64}$/.test(a.proofHash)&&Number.isFinite(a.validUntil)&&Number.isFinite(a.reviewUntil)&&Math.min(a.validUntil,a.reviewUntil)>now;
 }
 function stage(j){
  const x=j.payload, f=fixtures.get(x.assetUri);
  if(!f||f.synthetic!==true) return {reason:"fixture-missing"};
  if(j.attempts<=(f.transientFailures??0))return {retry:true};
  // Explicit stage contracts: extracted source notes -> understanding -> independently authored candidate.
  // Raw source notes never leave this function; no live model, fetch, shell, or database adapters.
  if(!Array.isArray(f.extracted)||f.extracted.length<1||f.extracted.length>8||!f.extracted.every(t=>bounded(t,2000))||
    !bounded(f.understanding,4000)||!f.draft||!bounded(f.draft.summary,8000)||!Array.isArray(f.draft.claims)||f.draft.claims.length<1||f.draft.claims.length>8||
    !f.draft.claims.every(t=>t&&bounded(t.proposition,4000)&&bounded(t.locator,1000)&&bounded(t.uncertainty,1000)))return {reason:"invalid-stage-output"};
  const statements=[f.draft.summary,...f.draft.claims.map(t=>t.proposition)];
  if(statements.some(t=>f.extracted.some(s=>norm(s)===norm(t))))return {reason:"verbatim-fixture-match"};
  if(new Set(f.draft.claims.map(t=>norm(t.proposition))).size!==f.draft.claims.length)return {reason:"duplicate-claim"};
  const a=rights.get(x.rightsId);
  return {candidate:{canonicalKey:[x.domain,x.conceptKey,x.locale,"global","general"].join(":"),domain:x.domain,locale:x.locale,jurisdiction:"global",context:"general",summary:f.draft.summary,claims:f.draft.claims.map(t=>({proposition:t.proposition,locator:t.locator,uncertainty:t.uncertainty,sourceUri:x.assetUri,rightsId:x.rightsId,proofHash:a.proofHash})),attribution:a.attribution,state:"proposed",verified:false,publishable:false,synthetic:true}};
 }
 function submit(input){
  const x=request(input), id=principal+":"+x.idempotencyKey, payloadKey=JSON.stringify(x), existing=jobs.get(id);
  if(existing){if(existing.payloadKey!==payloadKey)throw new Error("idempotency-conflict");return copy(existing);}
  if(jobs.size>=1000)throw new Error("job-limit");
  const j={id,payload:x,payloadKey,attempts:0,state:"queued",reason:null,candidateKey:null,paidCost:0};
  if(!admitted(x)){j.state="quarantined";j.reason="source-not-admitted";}
  jobs.set(id,j);return copy(j);
 }
 function batch(inputs){
  if(!Array.isArray(inputs)||inputs.length<1||inputs.length>maxBatch)throw new Error("batch-limit");
  const validated=inputs.map(request);
  return validated.map(x=>{try{return submit(x)}catch(e){return {state:"rejected",reason:e.message}}});
 }
 function run(id,{interrupt=false}={}){
  const j=jobs.get(id);if(!j)throw new Error("unknown-job");
  if(j.state!=="queued"&&j.state!=="retry")return copy(j);
  if(!admitted(j.payload)){j.state="quarantined";j.reason="source-not-admitted";return copy(j);}
  j.attempts++;j.state="processing";j.reason=null;
  if(interrupt)return copy(j);
  const out=stage(j);
  if(out.retry){j.state=j.attempts>=maxAttempts?"quarantined":"retry";j.reason=j.state==="retry"?"transient-fixture":"retry-exhausted";return copy(j);}
  if(out.reason||!admitted(j.payload)){j.state="quarantined";j.reason=out.reason??"source-not-admitted";return copy(j);}
  const c=out.candidate, fingerprint=JSON.stringify([norm(c.summary),c.claims.map(t=>norm(t.proposition)).sort()]), prior=candidates.get(c.canonicalKey);
  if(prior&&prior.fingerprint!==fingerprint){j.state="quarantined";j.reason="concept-revision-required";return copy(j);}
  const duplicate=fingerprints.get(fingerprint);
  if(duplicate){
   const existing=candidates.get(duplicate).candidate;
   const sameEvidence=existing.claims.every(t=>t.sourceUri===j.payload.assetUri&&t.rightsId===j.payload.rightsId&&t.proofHash===rights.get(j.payload.rightsId).proofHash)&&existing.attribution===c.attribution;
   if(!sameEvidence){j.state="quarantined";j.reason="duplicate-provenance-conflict";return copy(j);}
   j.state="duplicate";j.candidateKey=duplicate;return copy(j);
  }
  candidates.set(c.canonicalKey,{candidate:copy(c),fingerprint});fingerprints.set(fingerprint,c.canonicalKey);
  j.state="staged";j.candidateKey=c.canonicalKey;return copy(j);
 }
 function recover(id){
  const j=jobs.get(id);if(!j)throw new Error("unknown-job");
  if(j.state==="processing"){j.state=j.attempts>=maxAttempts?"quarantined":"retry";j.reason=j.state==="retry"?"interrupted":"retry-exhausted";}
  return copy(j);
 }
 return Object.freeze({submit,batch,run,recover,getCandidate:id=>{const c=candidates.get(id);return c?copy(c.candidate):null},getJob:id=>jobs.has(id)?copy(jobs.get(id)):null,counts:()=>({jobs:jobs.size,candidates:candidates.size,paidCost:0,providerCalls:0})});
}
