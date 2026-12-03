import {createHash} from 'node:crypto';
import {verifySyntheticTransfer} from './transfer-integrity-v1.mjs';
// Offline Doom consumer candidate; never wired to catalogue or live runtime.
export function createDoomConsumer({graphCall,clock,transferTrust=null,generation=1,existingCards=[]}){
 const digest=s=>createHash('sha256').update(s,'utf8').digest('hex');
 const trust=transferTrust===null?null:{keyId:transferTrust.keyId,publicKey:transferTrust.publicKey};
 const clone=x=>JSON.parse(JSON.stringify(x)),hex=x=>typeof x==="string"&&/^[0-9a-f]{64}$/.test(x),bounded=(x,n)=>typeof x==="string"&&x.trim().length>0&&x.length<=n;
 const canon=x=>typeof x==="string"&&/^[a-z0-9-]{1,80}:[a-z0-9-]{1,80}:en-AU:global:general$/.test(x);
 const exact=(x,ks)=>x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).sort().join(",")===ks.split(",").sort().join(",");
 const base={scope:"public",synthetic:true,modelBudget:0,embeddingBudget:0,context:{locale:"en-AU",jurisdiction:"global",units:"metric",audience:"public",profile:"general"},maxContextBytes:16384,policyGeneration:generation};
 const entries=new Map(),byConcept=new Map(),revoked=new Set(),existing=clone(existingCards);
 let through=0,checkpoint=null,lastTime=-1;
 if(!Array.isArray(existing)||existing.length>15000||!Number.isSafeInteger(generation)||generation<1)throw Error("invalid-consumer-config");
 const ids=new Set(existing.map(c=>c.id));
 const bytes=x=>{let n=0;for(const ch of JSON.stringify(x)){const p=ch.codePointAt(0);n+=p<=127?1:p<=2047?2:p<=65535?3:4}return n};
 const fail=reason=>({state:"held",reason,synthetic:true,publishable:false});
 function now(){const t=clock();if(!Number.isSafeInteger(t)||t<0||t<lastTime){checkpoint=null;return null}lastTime=t;return t}
 function request(op,extra){try{const r=graphCall(op,{...clone(base),...extra});return r?.state==="ok"&&r.synthetic===true&&r.publishable===false?r:null}catch{return null}}
 function sync(){
  const t=now();checkpoint=null;if(t===null)return fail("invalid-clock");
  for(let page=0;page<5;page++){
   const r=request("revocations",{after:through,limit:20});
   if(!r||!Array.isArray(r.events)||r.events.length>20||r.through!==through+r.events.length)return fail("feed-unavailable");
   let expected=through;
   for(const e of r.events){if(!exact(e,"sequence,revisionId,reason,synthetic")||e.sequence!==++expected||!hex(e.revisionId)||e.reason!=="eligibility-lost"||e.synthetic!==true)return fail("invalid-feed")}
   for(const e of r.events)revoked.add(e.revisionId);
   through=expected;
   if(r.checkpoint!==null){
    const c=r.checkpoint;
    if(!exact(c,"through,checkedAt,validUntil,generation,synthetic")||c.synthetic!==true||c.through!==through||c.generation!==generation||!Number.isSafeInteger(c.checkedAt)||!Number.isSafeInteger(c.validUntil)||c.checkedAt>t||t-c.checkedAt>=60000||c.validUntil<=t||c.validUntil>c.checkedAt+60000)return fail("invalid-checkpoint");
    const ack=request("ack",{sequence:through});
    if(!ack||ack.acknowledged!==through)return fail("ack-unavailable");
    checkpoint=clone(c);return {state:"synced",through,synthetic:true,publishable:false};
   }
   if(!r.events.length)return fail("feed-stalled");
  }
  return fail("feed-page-limit");
 }
 function eligible(t){return t!==null&&checkpoint!==null&&checkpoint.generation===generation&&checkpoint.through===through&&checkpoint.checkedAt<=t&&checkpoint.validUntil>t}
 function project(p,t){
  if(!exact(p,"canonicalKey,revisionId,contentHash,evidenceHash,summary,claims,attribution,validUntil,synthetic,publishable")||p.synthetic!==true||p.publishable!==false||!canon(p.canonicalKey)||![p.revisionId,p.contentHash,p.evidenceHash].every(hex)||!bounded(p.summary,4000)||!bounded(p.attribution,1000)||!Number.isSafeInteger(p.validUntil)||p.validUntil<=t||!Array.isArray(p.claims)||p.claims.length<1||p.claims.length>8)return null;
  for(const c of p.claims)if(!exact(c,"proposition,locator,uncertainty,sourceUri,rightsId,proofHash")||!bounded(c.proposition,4000)||!bounded(c.locator,1000)||!bounded(c.uncertainty,1000)||typeof c.sourceUri!=="string"||!/^https:\/\/example\.invalid\/[a-z0-9/-]{1,160}$/.test(c.sourceUri)||!bounded(c.rightsId,80)||!hex(c.proofHash))return null;
  if(!bounded(p.claims[0].proposition,600))return null;
  const id="ske-"+digest(p.canonicalKey);
  const card={id,type:"knowledge",topic:"wonder",visual:"orbit",minutes:1,title:p.canonicalKey.split(":")[1].replace(/-/g," "),body:p.summary,takeaway:p.claims[0].proposition,reflection:"",sourceTitle:"Synthetic SKE source",sourceUrl:p.claims[0].sourceUri,sourceNote:"SYNTHETIC — not for distribution. "+p.attribution+" | Evidence: "+p.evidenceHash,contentBasis:"original_summary",quoteText:null,quoteAuthor:null};
  if(bytes(card)>16384||card.title.length>180||card.sourceNote.length>1600)return null;
  const snapshot={card,canonicalKey:p.canonicalKey,revisionId:p.revisionId,contentHash:p.contentHash,evidenceHash:p.evidenceHash,claims:clone(p.claims),attribution:p.attribution,validUntil:p.validUntil,generation,synthetic:true,publishable:false};
  return {...snapshot,snapshotHash:digest(JSON.stringify(snapshot))};
 }
 function importOne(q){
  if(!exact(q,"canonicalKey,revisionId,contentHash")||!canon(q.canonicalKey)||!hex(q.revisionId)||!hex(q.contentHash))return fail("invalid-request");
  const t=now();if(t===null)return fail("invalid-clock");
  if(sync().state!=="synced")return fail("checkpoint-unavailable");
  const r=request("get",q),raw=r?.item;
  if(!raw||raw.canonicalKey!==q.canonicalKey||raw.revisionId!==q.revisionId||raw.contentHash!==q.contentHash)return fail("revision-unavailable");
  const p=trust?verifySyntheticTransfer(raw,{app:'doom',generation,keyId:trust.keyId},trust.publicKey):null;
  if(!p){checkpoint=null;return fail('transfer-integrity');}
  const s=project(p,t);if(!s||revoked.has(q.revisionId))return fail("ineligible-projection");
  if(sync().state!=="synced"||!eligible(now())||revoked.has(q.revisionId)||s.validUntil<=lastTime)return fail("checkpoint-unavailable");
  const old=entries.get(q.revisionId);
  if(old)return old.snapshotHash===s.snapshotHash?{state:"duplicate",revisionId:q.revisionId,synthetic:true,publishable:false}:fail("snapshot-conflict");
  if(byConcept.has(q.canonicalKey))return fail("revision-replacement-held");
  if(entries.size>=1000||ids.has(s.card.id)||[...entries.values()].some(x=>x.card.id===s.card.id))return fail("capacity-or-id-conflict");
  entries.set(q.revisionId,clone(s));byConcept.set(q.canonicalKey,q.revisionId);
  return {state:"staged",revisionId:q.revisionId,synthetic:true,publishable:false};
 }
 function visible(){
  const t=now();if(!eligible(t))return [];
  return [...entries.values()].filter(s=>s.validUntil>t&&!revoked.has(s.revisionId)).map(clone);
 }
 function batch(qs){if(!Array.isArray(qs)||qs.length<1||qs.length>20)return fail("batch-limit");return {state:"batch",results:qs.map(importOne),synthetic:true,publishable:false}}
 return Object.freeze({importOne,batch,sync,preview:visible,standalone:()=>clone(existing),status:()=>({staged:entries.size,revoked:revoked.size,visible:visible().length,through,synthetic:true,publishable:false})});
}
