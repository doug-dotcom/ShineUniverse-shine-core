import {createHash,sign,verify} from 'node:crypto';
import {validCard,safeSourceUrl} from './fixtures/doom-card-validator.pinned.mjs';
import {DOOM_PLANS} from './fixtures/doom-commercial/pro-plans.mjs';
import {subscriptionAccess} from './fixtures/doom-commercial/pro-subscriptions.mjs';
import {verifySyntheticTransfer} from './transfer-integrity-v1.mjs';
import {verifyIndividualReview} from './signed-review-v1.mjs';
export const commercialGates=Object.freeze(['rights','editorial','accessibility','privacy','cass','owner']);
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex'),int=x=>Number.isSafeInteger(x)&&x>=0,hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===k.split(',').sort().join(',');
function canonical(x){if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x)}
export const commercialDigest=x=>sha(canonical(x));
const held=()=>({state:'held',synthetic:true,publishable:false,productionState:'HOLD'});
export function signCommercialEvidence(b,k){if(k?.type!=='private'||k.asymmetricKeyType!=='ed25519')throw Error('invalid key');return {body:b,signature:sign(null,Buffer.from(canonical(b)),k).toString('hex')}}
export function reviewRightsManifest(evidenceJson,rights,now,until){
 try{
 const evidence=JSON.parse(evidenceJson);if(!Array.isArray(evidence)||!evidence.length||evidence.length>64||!Array.isArray(rights)||!rights.length||rights.length>64||!int(now)||!int(until)||until<=now)return null;
 const ids=new Set(evidence.map(e=>e.rightsId)),byId=new Map(rights.map(r=>[r.rightsId,r]));
 if(ids.size!==rights.length||byId.size!==rights.length)return null;
 for(const e of evidence){
 const r=byId.get(e.rightsId);
 if(!exact(r,'rightsId,sourceUri,attribution,proofHash,termsUri,licenceClass,rightsEvidence,assetScope,originGroup,commercial,adaptation,redistribution,acquisition,thirdPartyCleared,attributionChecked,territory,eligible,validUntil,reviewUntil,synthetic')||r.synthetic!==true||r.eligible!==true||r.sourceUri!==e.sourceUri||r.attribution!==e.attribution||r.proofHash!==e.proofHash||!hex(r.proofHash)||r.originGroup!==e.originGroup||r.territory!=='global'||!['cc0','cc-by','public-domain','written-permission','original'].includes(r.licenceClass)||!safeSourceUrl(r.termsUri)||typeof r.rightsEvidence!=='string'||!r.rightsEvidence.trim()||typeof r.assetScope!=='string'||!r.assetScope.trim()||!int(r.validUntil)||!int(r.reviewUntil)||Math.min(r.validUntil,r.reviewUntil)<until||!['commercial','adaptation','redistribution','acquisition','thirdPartyCleared','attributionChecked'].every(k=>r[k]===true))return null;
 }
 return [...rights].sort((a,b)=>a.rightsId.localeCompare(b.rightsId));
 }catch{return null}
}
function approved(evidence,binding,trust,now){
 if(!Array.isArray(evidence)||evidence.length!==commercialGates.length)return false;
 const roles=new Set(),keys=new Set();
 for(const e of evidence){
 const b=e?.body;
 if(!exact(e,'body,signature')||!exact(b,'contract,stageHead,doomHead,revisionId,evidenceHash,cardHash,rightsHash,tier,gate,issuedAt,expiresAt,keyId,synthetic,publishable')||b.contract!=='ske-doom-commercial-review-v1'||b.synthetic!==true||b.publishable!==false||!commercialGates.includes(b.gate)||roles.has(b.gate)||!int(b.issuedAt)||!int(b.expiresAt)||b.issuedAt>now||b.expiresAt<=now||b.expiresAt-b.issuedAt>300000||typeof e.signature!=='string'||!/^[a-f0-9]{128}$/.test(e.signature)||Object.entries(binding).some(([k,v])=>b[k]!==v))return false;
 const k=trust(b.keyId);if(k?.active!==true||k.synthetic!==true||k.gate!==b.gate||k.publicKey?.type!=='public'||k.publicKey.asymmetricKeyType!=='ed25519')return false;
 const fp=createHash('sha256').update(k.publicKey.export({type:'spki',format:'der'})).digest('hex');
 if(keys.has(fp)||!verify(null,Buffer.from(canonical(b)),k.publicKey,Buffer.from(e.signature,'hex')))return false;
 keys.add(fp);roles.add(b.gate);
 }return true;
}
// Only a trusted server can supply these functions. No catalogue writes, billing, or AI execution.
export function createDoomCommercialReview({stageHead,doomHead,generation,gate,store,consumer,readRights,readEntitlement,readApprovals,approvalTrust,reviewerTrust,transferTrust,clock=Date.now}){
 if(![stageHead,doomHead].every(x=>typeof x==='string'&&/^[0-9a-f]{40}$/.test(x))||!int(generation)||generation<1||!gate||!store||!consumer||[readRights,readEntitlement,readApprovals,approvalTrust,reviewerTrust].some(x=>typeof x!=='function'))throw Error('invalid review dependencies');
 const qualify=async(tier)=>{
 if(!Object.hasOwn(DOOM_PLANS,tier)||tier==='pro_plus')return false;
 if(tier==='lite')return true;
 const r=await readEntitlement();
 return r?.synthetic===true&&r.activeSession===true&&r.subscription?.subject===r.subject&&r.subscription.plan==='pro'&&subscriptionAccess(r.subscription,{now:Math.floor(clock()/1000),plusEnabled:false});
 };
 async function inspect(q,tier){
 if(!await qualify(tier))return null;
 const r=await gate.run({environment:'disposable-ci',operation:'get',args:[q]});
 if(r?.state!=='offline-admitted'||r.productionState!=='HOLD'||r.liveRegistration!==false||r.publishable!==false)return null;
 const raw=r.result?.item,manifest=r.result?.provenance,now=clock();
 const p=verifySyntheticTransfer(raw,{app:'doom',generation,keyId:transferTrust.keyId},transferTrust.publicKey);
 if(!p||p.revisionId!==q.revisionId||p.canonicalKey!==q.canonicalKey||p.contentHash!==q.contentHash||p.validUntil<=now||typeof manifest!=='string'||sha(manifest)!==p.evidenceHash||!verifyIndividualReview(r.result.reviewerReceipt,raw,reviewerTrust,now))return null;
 const db=await store.load(),rows=db?.snapshots?.filter(x=>x.revision_id===p.revisionId);
 if(rows?.length!==1||sha(rows[0].snapshot_json)!==rows[0].snapshot_hash)return null;
 const snapshot=JSON.parse(rows[0].snapshot_json),card=snapshot.card;
 if(snapshot.synthetic!==true||snapshot.publishable!==false||snapshot.generation!==generation||snapshot.revisionId!==p.revisionId||snapshot.evidenceJson!==manifest||commercialDigest(snapshot.signedTransfer)!==commercialDigest(raw)||commercialDigest(snapshot.reviewerReceipt)!==commercialDigest(r.result.reviewerReceipt)||!validCard(card)||card.type!=='knowledge'||card.body!==p.summary)return null;
 const credits=[...new Set(JSON.parse(manifest).map(e=>e.attribution+' — '+e.sourceUri))];
 if(card.sourceNote!=='SYNTHETIC — not for distribution. '+credits.join(' | '))return null;
 const visible=await consumer.preview();if(!visible.some(c=>commercialDigest(c)===commercialDigest(card)))return null;
 const rights=reviewRightsManifest(manifest,await readRights(JSON.parse(manifest).map(e=>e.rightsId)),now,p.validUntil);
 if(!rights)return null;
 const binding={stageHead,doomHead,revisionId:p.revisionId,evidenceHash:p.evidenceHash,cardHash:commercialDigest(card),rightsHash:commercialDigest(rights),tier};
 if(!approved(await readApprovals(binding),binding,approvalTrust,now))return null;
 return {binding,card,rights};
 }
 return Object.freeze({
 async preview(request){try{
 if(!exact(request,'environment,tier,query')||request.environment!=='disposable-ci'||!exact(request.query,'scope,synthetic,modelBudget,embeddingBudget,context,maxContextBytes,policyGeneration,canonicalKey,revisionId,contentHash')||request.query.modelBudget!==0||request.query.embeddingBudget!==0||!hex(request.query.revisionId))return held();
 const q=JSON.parse(JSON.stringify(request.query)),a=await inspect(q,request.tier),b=a&&await inspect(q,request.tier);
 if(!b||commercialDigest(a.binding)!==commercialDigest(b.binding))return held();
 return {state:'review-only',synthetic:true,publishable:false,productionState:'HOLD',catalogueWrite:false,paymentEnabled:false,aiEnabled:false,card:b.card,rights:b.rights,reviewBinding:b.binding};
 }catch{return held()}},
 standalone:()=>consumer.standalone()
 });
}
