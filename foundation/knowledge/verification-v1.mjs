import {createHash} from 'node:crypto';
// Offline synthetic verification only. Trusted adapters are fixture dependencies, not runtime authentication.
function verificationCore({readStaged,rights,evidence,reviewers,clock,digest}){
 const revisions=new Map(),receipts=new Map(),heads=new Map(),invalidations=new Map();
 const copy=x=>JSON.parse(JSON.stringify(x)), bounded=(x,n)=>typeof x==="string"&&x.trim().length>0&&x.length<=n;
 const hex=x=>typeof x==="string"&&/^[0-9a-f]{64}$/.test(x);
 const key=x=>typeof x==="string"&&/^[a-z0-9][a-z0-9-]{0,79}$/.test(x);
 const asset=x=>typeof x==="string"&&/^https:\/\/example\.invalid\/[a-z0-9/-]{1,160}$/.test(x);
 const exact=(x,keys)=>x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).sort().join(",")===keys.split(",").sort().join(",");
 const hash=x=>digest(JSON.stringify(x));
 const policy="ske-verification-v1",maxAge=86400000;
 const now=()=>{let t=clock();if(!Number.isSafeInteger(t)||t<0)throw Error("invalid-clock");return t;};
 function candidateShape(c){
  if(!exact(c,"canonicalKey,domain,locale,jurisdiction,context,summary,claims,attribution,state,verified,publishable,synthetic")||c.synthetic!==true||c.state!=="proposed"||c.verified!==false||c.publishable!==false||!key(c.domain)||c.locale!=="en-AU"||c.jurisdiction!=="global"||c.context!=="general"||!bounded(c.summary,8000)||!bounded(c.attribution,2000)||!Array.isArray(c.claims)||c.claims.length<1||c.claims.length>8)throw Error("invalid-candidate");
  const bits=typeof c.canonicalKey==="string"?c.canonicalKey.split(":"):[];
  if(bits.length!==5||bits[0]!==c.domain||!key(bits[1])||bits[2]!==c.locale||bits[3]!==c.jurisdiction||bits[4]!==c.context)throw Error("invalid-canonical-key");
  const claims=c.claims.map(x=>{
   if(!exact(x,"proposition,locator,uncertainty,sourceUri,rightsId,proofHash")||!bounded(x.proposition,4000)||!bounded(x.locator,1000)||!bounded(x.uncertainty,1000)||!asset(x.sourceUri)||!key(x.rightsId)||!hex(x.proofHash))throw Error("invalid-claim");
   return {proposition:x.proposition,locator:x.locator,uncertainty:x.uncertainty,sourceUri:x.sourceUri,rightsId:x.rightsId,proofHash:x.proofHash};
  });
  if(new Set(claims.map(x=>x.proposition.normalize("NFKC").trim().toLowerCase().replace(/\s+/g," "))).size!==claims.length)throw Error("duplicate-claim");
  return {canonicalKey:c.canonicalKey,domain:c.domain,locale:c.locale,jurisdiction:c.jurisdiction,context:c.context,summary:c.summary,claims,attribution:c.attribution,synthetic:true};
 }
 function register(jobId,{previous=null}={}){
  if(!bounded(jobId,200))throw Error("invalid-job");
  const staged=readStaged(jobId);
  if(!staged||staged.jobState!=="staged"||staged.author!=="ske-synthetic-ingest")throw Error("not-staged");
  const c=candidateShape(staged.candidate),existing=heads.get(c.canonicalKey),contentHash=hash(c);
  if(existing&&revisions.get(existing).contentHash===contentHash)return copy(revisions.get(existing));
  if((existing??null)!==previous)throw Error("revision-conflict");
  if(revisions.size>=1000)throw Error("revision-limit");
  const revision=existing?revisions.get(existing).revision+1:1, id=hash([c.canonicalKey,revision,contentHash,previous]);
  const record={id,revision,previous,contentHash,author:staged.author,registeredAt:now(),candidate:c};
  revisions.set(id,record);heads.set(c.canonicalKey,id);return copy(record);
 }
 function permitted(id,uri,proof,attribution,t){
  const a=rights.get(id);
  return a&&a.synthetic===true&&a.assetUri===uri&&a.proofHash===proof&&a.disposition==="approved"&&a.withdrawn===false&&a.territory==="global"&&["primary","peer_reviewed","institutional"].includes(a.reliability)&&["cc0","cc-by","public-domain","written-permission","original"].includes(a.licenceClass)&&["commercial","acquisition","adaptation","redistribution","thirdPartyCleared","attributionChecked"].every(k=>a[k]===true)&&bounded(a.attribution,2000)&&a.attribution===attribution&&Number.isSafeInteger(a.validUntil)&&Number.isSafeInteger(a.reviewUntil)&&Math.min(a.validUntil,a.reviewUntil)>t?a:null;
 }
 function assess(r,t){
  const list=evidence.get(r.contentHash);
  if(!Array.isArray(list)||list.length<1||list.length>64)return {reason:"evidence-missing-or-unbounded"};
  const ids=new Set(),out=[];let until=t+maxAge;
  for(const e of list){
   if(!exact(e,"id,contentHash,claimIndex,proposition,sourceUri,rightsId,proofHash,attribution,locator,originGroup,stance,observedAt,validUntil,integrityHash,synthetic")||!key(e.id)||ids.has(e.id)||e.synthetic!==true||e.contentHash!==r.contentHash||!Number.isInteger(e.claimIndex)||e.claimIndex<0||e.claimIndex>=r.candidate.claims.length||e.proposition!==r.candidate.claims[e.claimIndex].proposition||!asset(e.sourceUri)||!key(e.rightsId)||!hex(e.proofHash)||!bounded(e.attribution,2000)||!bounded(e.locator,1000)||!key(e.originGroup)||!["support","contradict","uncertain"].includes(e.stance)||!Number.isSafeInteger(e.observedAt)||!Number.isSafeInteger(e.validUntil)||e.observedAt>t||t-e.observedAt>=maxAge||e.validUntil<=t||e.validUntil<=e.observedAt)return {reason:"evidence-invalid-or-stale"};
   const {integrityHash,...body}=e;
   if(!hex(integrityHash)||hash(body)!==integrityHash)return {reason:"evidence-integrity"};
   const a=permitted(e.rightsId,e.sourceUri,e.proofHash,e.attribution,t);
   if(!a)return {reason:"evidence-rights-ineligible"};
   ids.add(e.id);out.push(e);until=Math.min(until,e.validUntil,e.observedAt+maxAge,a.validUntil,a.reviewUntil);
  }
  const claims=[];
  for(let i=0;i<r.candidate.claims.length;i++){
   const c=r.candidate.claims[i], rows=out.filter(e=>e.claimIndex===i);
   if(!permitted(c.rightsId,c.sourceUri,c.proofHash,r.candidate.attribution,t))return {reason:"original-rights-ineligible"};
   if(rows.some(e=>e.stance==="contradict"))return {reason:"contradiction"};
   if(rows.some(e=>e.stance==="uncertain"))return {reason:"uncertainty-unresolved"};
   const supports=rows.filter(e=>e.stance==="support");
   if(!supports.some(e=>e.sourceUri===c.sourceUri&&e.rightsId===c.rightsId&&e.proofHash===c.proofHash&&e.locator===c.locator))return {reason:"original-evidence-unbound"};
   if(new Set(supports.map(e=>e.originGroup)).size<2||new Set(supports.map(e=>e.sourceUri)).size<2)return {reason:"insufficient-independent-corroboration"};
   claims.push({claimIndex:i,evidenceIds:supports.map(e=>e.id).sort(),confidence:"corroborated",uncertainty:c.uncertainty});
  }
  return {claims,evidenceHash:hash(out.slice().sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)),validUntil:until};
 }
 function review(id,principal,{decision,reason,summarySupported,atomicClaims}={}){
  const r=revisions.get(id);if(!r)throw Error("unknown-revision");
  const actor=reviewers.get(principal);
  if(!actor||actor.synthetic!==true||actor.role!=="ske_review"||actor.active!==true||principal===r.author)throw Error("reviewer-denied");
  if(heads.get(r.candidate.canonicalKey)!==id)throw Error("superseded");
  if(receipts.has(id))throw Error("immutable-review");
  if(!["approve","reject"].includes(decision)||!bounded(reason,2000)||typeof summarySupported!=="boolean"||typeof atomicClaims!=="boolean")throw Error("invalid-review");
  const t=now(),a=assess(r,t);
  const failure=decision==="reject"?"reviewer-rejected":!summarySupported?"summary-not-supported":!atomicClaims?"non-atomic-claims":a.reason;
  const receipt={id,revision:r.revision,contentHash:r.contentHash,reviewer:principal,policy,reviewedAt:t,decision:failure?"quarantined":"synthetic-approved",reasonCode:failure??"corroborated",rationale:reason,claims:failure?[]:a.claims,evidenceHash:failure?null:a.evidenceHash,validUntil:failure?t:a.validUntil,synthetic:true,publishable:false};
  receipts.set(id,receipt);return copy(receipt);
 }
 function status(id){
  const r=revisions.get(id),receipt=receipts.get(id);if(!r)return {state:"unavailable",publishable:false};
  if(heads.get(r.candidate.canonicalKey)!==id)return {state:"superseded",publishable:false};
  if(!receipt)return {state:"proposed",publishable:false};
  if(receipt.decision!=="synthetic-approved")return {state:"quarantined",reason:receipt.reasonCode,publishable:false};
  const invalidate=reason=>{invalidations.set(id,reason);return {state:"quarantined",reason,publishable:false};};
  if(invalidations.has(id))return {state:"quarantined",reason:invalidations.get(id),publishable:false};
  const t=now(),actor=reviewers.get(receipt.reviewer),a=assess(r,t);
  if(t<receipt.reviewedAt)return invalidate("clock-rollback");
  if(!actor||actor.active!==true||actor.synthetic!==true||actor.role!=="ske_review")return invalidate("reviewer-revoked");
  if(t>=receipt.validUntil||a.reason||a.evidenceHash!==receipt.evidenceHash)return invalidate(a.reason??"review-stale-or-changed");
  return {state:"synthetic-approved",receipt:copy(receipt),publishable:false};
 }
 return Object.freeze({register,review,status,getRevision:id=>revisions.has(id)?copy(revisions.get(id)):null,getReceipt:id=>receipts.has(id)?copy(receipts.get(id)):null});
}
export const canonicalDigest = s => createHash('sha256').update(s,'utf8').digest('hex');
export function createVerificationEngine(deps){return verificationCore({...deps,digest:canonicalDigest});}
