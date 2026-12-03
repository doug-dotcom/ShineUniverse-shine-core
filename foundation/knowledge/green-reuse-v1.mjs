import {sealSyntheticTransfer} from './transfer-integrity-v1.mjs';
// Offline SKE adapter candidate only. No external Green call or publication authority.
export function createGreenKnowledgeAdapter({verification,policies,pins,clock,transferIssuer=null}){
 const metrics={hits:0,misses:0,denials:0,suggestions:0,modelCalls:0,embeddingCalls:0,paidCost:0};
 const exact=(x,ks)=>x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).sort().join(",")===ks.split(",").sort().join(",");
 const hex=x=>typeof x==="string"&&/^[0-9a-f]{64}$/.test(x);
 const canon=x=>typeof x==="string"&&/^[a-z0-9-]{1,80}:[a-z0-9-]{1,80}:en-AU:global:general$/.test(x);
 const context=x=>exact(x,"locale,jurisdiction,units,audience,profile")&&x.locale==="en-AU"&&x.jurisdiction==="global"&&x.units==="metric"&&x.audience==="public"&&x.profile==="general";
 const clone=x=>JSON.parse(JSON.stringify(x));
 const deny=()=>{metrics.denials++;return {state:"denied",publishable:false,providerCalls:0}};
 const miss=()=>{metrics.misses++;return {state:"miss",publishable:false,providerCalls:0}};
 function eligible(app,request){
  const p=policies.get(app);
  return p?.synthetic===true&&p.active===true&&p.publicReuse===true&&Number.isSafeInteger(p.generation)&&p.generation===request.policyGeneration&&request.scope==="public"&&request.synthetic===true&&request.modelBudget===0&&request.embeddingBudget===0&&context(request.context)&&Number.isSafeInteger(request.maxContextBytes)&&request.maxContextBytes>=1&&request.maxContextBytes<=16384;
 }
 function read(app,pin,t){
  try {
  if(!pin||pin.synthetic!==true||pin.app!==app||pin.policyGeneration!==policies.get(app)?.generation||!canon(pin.canonicalKey)||!hex(pin.revisionId)||!hex(pin.contentHash)||!hex(pin.evidenceHash)||!context(pin.context)||!Number.isSafeInteger(pin.validUntil)||pin.validUntil<=t)return null;
  const v=verification.getRevision(pin.revisionId),s=verification.status(pin.revisionId),r=s?.receipt;
  if(!v||v.id!==pin.revisionId||v.contentHash!==pin.contentHash||v.candidate.canonicalKey!==pin.canonicalKey||v.candidate.synthetic!==true||s.state!=="synthetic-approved"||s.publishable!==false||!r||r.synthetic!==true||r.publishable!==false||r.id!==v.id||r.contentHash!==v.contentHash||r.evidenceHash!==pin.evidenceHash||!Number.isSafeInteger(r.validUntil)||r.validUntil<=t)return null;
  return {revision:v,receipt:r,validUntil:Math.min(pin.validUntil,r.validUntil)};
  } catch {return null;}
 }
 function envelope(app,q,op){
  const common="scope,synthetic,modelBudget,embeddingBudget,context,maxContextBytes,policyGeneration";
  if(!exact(q,common+(op==="reuse"?",canonicalKey,revisionId,contentHash":",canonicalKey"))||!eligible(app,q)||!canon(q.canonicalKey)||op==="reuse"&&(!hex(q.revisionId)||!hex(q.contentHash)))return false;
  return true;
 }
 // Conservative bound on UTF-8 size without a tokenizer; actual token savings not measured.
 function bytes(s){let n=0;for(const ch of s){const p=ch.codePointAt(0);n+=p<=127?1:p<=2047?2:p<=65535?3:4;}return n;}
 function reuse(app,q){
  if(!envelope(app,q,"reuse"))return deny();
  const t=clock();if(!Number.isSafeInteger(t)||t<0)return deny();
  const pin=pins.get(app+":"+q.canonicalKey);
  if(!pin||pin.canonicalKey!==q.canonicalKey||pin.revisionId!==q.revisionId||pin.contentHash!==q.contentHash)return miss();
  const a=read(app,pin,t);if(!a)return miss();
  const v=a.revision,r=a.receipt;
  const payload={canonicalKey:v.candidate.canonicalKey,revisionId:v.id,contentHash:v.contentHash,evidenceHash:r.evidenceHash,summary:v.candidate.summary,claims:v.candidate.claims,attribution:v.candidate.attribution,validUntil:a.validUntil,synthetic:true,publishable:false};
  let delivered=payload;
  if(transferIssuer!==null){try{delivered=sealSyntheticTransfer(payload,{app,generation:q.policyGeneration,keyId:transferIssuer.keyId},transferIssuer.privateKey);}catch{return miss();}}
  const size=bytes(JSON.stringify(delivered));if(size>q.maxContextBytes)return miss();
  metrics.hits++;
  return {state:"synthetic-hit",payload:clone(delivered),contextBytes:size,providerCalls:0,publishable:false};
 }
 function suggestions(app,q){
  if(!envelope(app,q,"suggest"))return deny();
  const t=clock();if(!Number.isSafeInteger(t)||t<0)return deny();
  const origin=read(app,pins.get(app+":"+q.canonicalKey),t);if(!origin||origin.revision.candidate.canonicalKey!==q.canonicalKey)return miss();
  if(pins.size>1000)return miss();
  const words=s=>new Set(s.toLowerCase().match(/[a-z0-9]+/g)??[]);
  const base=words(origin.revision.candidate.summary),out=[];
  for(const p of pins.values()){
   if(p?.app!==app||p.canonicalKey===q.canonicalKey)continue;
   const other=read(app,p,t);if(!other)continue;
   const w=words(other.revision.candidate.summary),union=new Set([...base,...w]),overlap=[...base].filter(x=>w.has(x)).length;
   if(overlap>0)out.push({canonicalKey:p.canonicalKey,revisionId:p.revisionId,score:overlap/union.size,kind:"lexical-suggestion",factualProof:false,publishable:false});
  }
  out.sort((a,b)=>b.score-a.score||a.canonicalKey.localeCompare(b.canonicalKey));
  const result=out.slice(0,5);if(bytes(JSON.stringify(result))>q.maxContextBytes)return miss();
  metrics.suggestions+=result.length;return {state:"suggestions",items:result,providerCalls:0,publishable:false};
 }
 return Object.freeze({reuse,suggestions,metrics:()=>({...metrics})});
}
