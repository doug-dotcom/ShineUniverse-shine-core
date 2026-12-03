import {createHash,randomBytes,verify} from 'node:crypto';
import {verifyIndividualReview} from './signed-review-v1.mjs';
import {verifySyntheticTransfer} from './transfer-integrity-v1.mjs';
import {validCard} from './fixtures/doom-card-validator.pinned.mjs';
// Offline-only isolated consumer. Query is trusted internal store executor, never exposed to app callers.
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
const int=x=>Number.isSafeInteger(x)&&x>=0,hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===k.split(',').sort().join(',');
const clone=x=>JSON.parse(JSON.stringify(x));
function canonical(x){if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x)}
function authenticate(r,kind,g,nonce,trust){
 try{
 if(!exact(r,'contract,kind,app,generation,nonce,keyId,payload,signature')||r.contract!=='ske-revocation-v1'||r.kind!==kind||r.app!=='doom'||r.generation!==g||r.nonce!==nonce||!hex(nonce)||r.keyId!==trust.keyId||typeof r.signature!=='string'||!/^[0-9a-f]{128}$/.test(r.signature))return null;
 const {signature,...body}=r;return verify(null,Buffer.from(canonical(body),'utf8'),trust.publicKey,Buffer.from(signature,'hex'))?r.payload:null;
 }catch{return null}
}
function pageShape(p,g,through){
 if(!exact(p,'app,generation,after,through,head,events,checkedAt,checkpointUntil,synthetic')||p.app!=='doom'||p.generation!==g||p.synthetic!==true||p.after!==through||!int(p.through)||!int(p.head)||p.head<p.through||!int(p.checkedAt)||!Array.isArray(p.events)||p.events.length>20||p.through!==through+p.events.length)return false;
 if(p.checkpointUntil!==null&&(!int(p.checkpointUntil)||p.checkpointUntil<=p.checkedAt||p.checkpointUntil>p.checkedAt+60000||p.through!==p.head))return false;
 return p.events.every((e,i)=>exact(e,'sequence,kind,externalId,reason')&&e.sequence===through+i+1&&['revision','edge'].includes(e.kind)&&hex(e.externalId)&&e.reason==='eligibility-lost');
}
function project(raw,evidenceJson,g,trust,previousRevision){
 const p=verifySyntheticTransfer(raw,{app:'doom',generation:g,keyId:trust.keyId},trust.publicKey);
 if(!p||typeof evidenceJson!=='string'||Buffer.byteLength(evidenceJson,'utf8')>48000||sha(evidenceJson)!==p.evidenceHash)return null;
 const evidence=JSON.parse(evidenceJson);
 if(!Array.isArray(evidence)||evidence.length<1||evidence.length>64)return null;
 const ids=new Set();
 for(const e of evidence){
 if(!exact(e,'id,contentHash,claimIndex,proposition,sourceUri,rightsId,proofHash,attribution,locator,originGroup,stance,observedAt,validUntil,synthetic,integrityHash')||typeof e.id!=='string'||ids.has(e.id)||e.synthetic!==true||e.stance!=='support'||e.contentHash!==p.contentHash||!int(e.claimIndex)||e.claimIndex>=p.claims.length||e.proposition!==p.claims[e.claimIndex].proposition||!hex(e.proofHash)||typeof e.attribution!=='string'||!e.attribution.trim()||typeof e.locator!=='string'||!e.locator.trim()||typeof e.originGroup!=='string'||!e.originGroup||typeof e.sourceUri!=='string'||!/^https:\/\/example\.invalid\/[a-z0-9/-]{1,160}$/.test(e.sourceUri)||!int(e.observedAt)||!int(e.validUntil)||e.validUntil<p.validUntil||e.observedAt>=e.validUntil)return null;
 const {integrityHash,...body}=e;if(sha(JSON.stringify(body))!==integrityHash)return null;ids.add(e.id);
 }
 for(let i=0;i<p.claims.length;i++){
 const c=p.claims[i],rows=evidence.filter(e=>e.claimIndex===i);
 if(new Set(rows.map(e=>e.originGroup)).size<2||new Set(rows.map(e=>e.sourceUri)).size<2||!rows.some(e=>e.sourceUri===c.sourceUri&&e.rightsId===c.rightsId&&e.proofHash===c.proofHash&&e.locator===c.locator&&e.attribution===p.attribution))return null;
 }
 const credits=[...new Set(evidence.map(e=>e.attribution+' — '+e.sourceUri))];
 const card={id:'ske-'+sha(p.canonicalKey),type:'knowledge',topic:'wonder',visual:'orbit',minutes:1,title:p.canonicalKey.split(':')[1].replace(/-/g,' '),body:p.summary,takeaway:p.claims[0].proposition,reflection:'',sourceTitle:'Synthetic SKE sources',sourceUrl:p.claims[0].sourceUri,sourceNote:'SYNTHETIC — not for distribution. '+credits.join(' | '),contentBasis:'original_summary',quoteText:null,quoteAuthor:null};
 if(!validCard(card))return null;
 return {canonicalKey:p.canonicalKey,revisionId:p.revisionId,previousRevision,generation:g,signedTransfer:raw,evidenceJson,card,synthetic:true,publishable:false};
}
export function createDoomSnapshotStore({query,generation}){
 if(typeof query!=='function'||!int(generation)||generation<1)throw Error('invalid store');
 const one=async(sql,args)=>{const r=await query(sql,args);if(r?.rows?.length!==1)throw Error('store response');return r.rows[0].result};
 return Object.freeze({
 load:()=>one('select knowledge.doom_store_load($1) as result',[generation]),
 page:(ordinal,p)=>one('select knowledge.doom_commit_page($1,$2,$3::jsonb) as result',[generation,ordinal,JSON.stringify(p)]),
 ack:(id,p)=>one('select knowledge.doom_commit_ack($1,$2::uuid,$3::jsonb) as result',[generation,id,JSON.stringify(p)]),
 stage:s=>{const p=JSON.stringify(s);return one('select knowledge.doom_stage_snapshot($1,$2,$3,$4,$5,$6) as result',[generation,s.canonicalKey,s.revisionId,s.previousRevision,p,sha(p)])}
 });
}
export function createDurableDoomConsumer({store,service,generation,checkpointTrust,transferTrust,clock=Date.now,existingCards=[],reviewerTrust=null}){
 if(!store||!service||!int(generation)||generation<1||checkpointTrust?.publicKey?.type!=='public'||checkpointTrust.publicKey.asymmetricKeyType!=='ed25519'||transferTrust?.publicKey?.type!=='public'||transferTrust.publicKey.asymmetricKeyType!=='ed25519')throw Error('invalid consumer');
 const existing=clone(existingCards);let checkpoint=null,busy=false,lastTime=-1;
 const fail=()=>{checkpoint=null;return {state:'held',synthetic:true,publishable:false}};
 const now=()=>{const t=clock();if(!int(t)||t<lastTime){checkpoint=null;return null}lastTime=t;return t};
 const nonce=()=>randomBytes(32).toString('hex');
 async function read(){
 const db=await store.load();if(!db||!Array.isArray(db.pages)||db.pages.length>1000||!Array.isArray(db.acks)||db.acks.length>1000||!Array.isArray(db.snapshots)||db.snapshots.length>1000)throw Error('invalid durable state');
 let through=0,ordinal=0;const revoked=new Set(),pages=new Map(),items=new Map(),heads=new Map();
 for(const r of db.pages){const p=authenticate(r.envelope,'page',generation,r.nonce,checkpointTrust);if(r.generation!==generation||r.ordinal!==++ordinal||r.after_seq!==through||!pageShape(p,generation,through)||r.through_seq!==p.through)throw Error('invalid persisted page');for(const e of p.events)if(e.kind==='revision')revoked.add(e.externalId);through=p.through;pages.set(r.id,p);}
 for(const r of db.acks){const p=pages.get(r.page_id),a=authenticate(r.envelope,'ack',generation,r.envelope?.nonce,checkpointTrust);if(r.generation!==generation||!p||!exact(a,'acknowledged')||!int(a.acknowledged)||a.acknowledged<p.through)throw Error('invalid persisted ack');}
 for(const r of db.snapshots){
 if(r.generation!==generation||typeof r.snapshot_json!=='string'||sha(r.snapshot_json)!==r.snapshot_hash)throw Error('snapshot digest');
 const s=JSON.parse(r.snapshot_json),p=project(s.signedTransfer,s.evidenceJson,generation,transferTrust,s.previousRevision);
 if(reviewerTrust!==null||Object.hasOwn(s,'reviewerReceipt')){if(!p||!verifyIndividualReview(s.reviewerReceipt,p.signedTransfer,reviewerTrust,0,{historical:true}))throw Error('stored reviewer signature');p.reviewerReceipt=s.reviewerReceipt;}
 if(!p||canonical(p)!==canonical(s)||s.revisionId!==r.revision_id||s.canonicalKey!==r.canonical_key||s.previousRevision!==r.previous_revision||items.has(s.revisionId))throw Error('stored snapshot integrity');items.set(s.revisionId,s);
 }
 for(const s of items.values()){
 if(s.previousRevision!==null){const p=items.get(s.previousRevision);if(!p||p.canonicalKey!==s.canonicalKey||!revoked.has(p.revisionId))throw Error('invalid replacement');}
 if(![...items.values()].some(n=>n.previousRevision===s.revisionId)){if(heads.has(s.canonicalKey))throw Error('duplicate head');heads.set(s.canonicalKey,s);}
 }
 return {through,ordinal,revoked,items,heads};
 }
 async function syncInner(){
 checkpoint=null;let state=await read(),t=now();if(t===null)return fail();
 for(let i=0;i<5;i++){
 const n=nonce(),raw=await service.page({after:state.through,limit:20,nonce:n}),p=authenticate(raw,'page',generation,n,checkpointTrust);t=now();
 if(t===null||!pageShape(p,generation,state.through)||p.checkedAt>t||t-p.checkedAt>=60000)return fail();
 const pageId=await store.page(state.ordinal+1,raw);if(typeof pageId!=='string')return fail();
 state=await read();
 if(p.checkpointUntil!==null){
 const an=nonce(),ack=await service.ack({sequence:p.through,nonce:an}),a=authenticate(ack,'ack',generation,an,checkpointTrust);t=now();
 if(t===null||!exact(a,'acknowledged')||!int(a.acknowledged)||a.acknowledged<p.through||p.checkpointUntil<=t||state.through!==p.through||!await store.ack(pageId,ack))return fail();
 checkpoint={through:state.through,ordinal:state.ordinal,validUntil:p.checkpointUntil};return {state:'synced',through:state.through,synthetic:true,publishable:false};
 }
 if(p.through===p.head||!p.events.length)return fail();
 }return fail();
 }
 async function exclusive(fn){if(busy)return fail();busy=true;try{return await fn()}catch{return fail()}finally{busy=false}}
 const fresh=(s,t)=>t!==null&&checkpoint&&checkpoint.through===s.through&&checkpoint.ordinal===s.ordinal&&checkpoint.validUntil>t;
 return Object.freeze({
 sync:()=>exclusive(syncInner),
 importOne:(q,{previousRevision=null}={})=>exclusive(async()=>{
 if((await syncInner()).state!=='synced')return fail();
 const r=await service.retrieve('get',q),raw=r?.item;
 if(r?.state!=='ok'||!raw||raw.revisionId!==q.revisionId||raw.contentHash!==q.contentHash||raw.canonicalKey!==q.canonicalKey)return fail();
 const s=project(raw,r.provenance,generation,transferTrust,previousRevision);if(!s||existing.some(c=>c.id===s.card.id))return fail();
 if(reviewerTrust!==null||Object.hasOwn(r,'reviewerReceipt')){if(!verifyIndividualReview(r.reviewerReceipt,raw,reviewerTrust,now()))return fail();s.reviewerReceipt=r.reviewerReceipt;}
 if((await syncInner()).state!=='synced')return fail();
 const state=await read(),t=now();if(!fresh(state,t)||state.revoked.has(s.revisionId)||raw.validUntil<=t)return fail();
 const old=state.items.get(s.revisionId);
 if(old){if(canonical(old)!==canonical(s))return fail();return {state:'duplicate',synthetic:true,publishable:false}}
 const head=state.heads.get(s.canonicalKey);
 if((head?.revisionId??null)!==previousRevision||previousRevision!==null&&!state.revoked.has(previousRevision))return fail();
 const result=await store.stage(s);if(!['staged','duplicate'].includes(result))return fail();
 return {state:result,synthetic:true,publishable:false};
 }),
 async preview(){try{if(busy)return [];const s=await read(),t=now();if(!fresh(s,t))return [];return clone([...s.heads.values()].filter(x=>!s.revoked.has(x.revisionId)&&x.signedTransfer.validUntil>t&&(reviewerTrust===null&&!Object.hasOwn(x,'reviewerReceipt')||verifyIndividualReview(x.reviewerReceipt,x.signedTransfer,reviewerTrust,t))).map(x=>x.card))}catch{checkpoint=null;return []}},
 standalone:()=>clone(existing)
 });
}
