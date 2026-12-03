import {randomBytes,sign,verify} from 'node:crypto';
import {verifySyntheticTransfer} from './transfer-integrity-v1.mjs';
// Offline only. Separate pinned public keys; no network transport or live key provisioning.
const int=x=>Number.isSafeInteger(x)&&x>=0,hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const exact=(x,ks)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===ks.split(',').sort().join(',');
const no=()=>({state:'unavailable',synthetic:true,publishable:false});
const body=(kind,app,generation,nonce,keyId,payload)=>({contract:'ske-revocation-v1',kind,app,generation,nonce,keyId,payload});
function canonical(x){if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x)}
const bytes=x=>Buffer.from(canonical(x),'utf8');
function envelope(kind,app,generation,nonce,issuer,payload){
 const b=body(kind,app,generation,nonce,issuer.keyId,payload);
 return {...b,signature:sign(null,bytes(b),issuer.privateKey).toString('hex')};
}
function authentic(r,kind,app,generation,nonce,trust){
 try{
 if(!exact(r,'contract,kind,app,generation,nonce,keyId,payload,signature')||r.contract!=='ske-revocation-v1'||r.kind!==kind||r.app!==app||r.generation!==generation||r.nonce!==nonce||r.keyId!==trust.keyId||typeof r.signature!=='string'||!/^[0-9a-f]{128}$/.test(r.signature))return null;
 const {signature,...b}=r;return verify(null,bytes(b),trust.publicKey,Buffer.from(signature,'hex'))?r.payload:null;
 }catch{return null}
}
export function createDurableRevocationService({query,graph,app,generation,issuer}){
 if(typeof query!=='function'||!graph||!['doom','shine-ai'].includes(app)||!int(generation)||generation<1||issuer?.privateKey?.asymmetricKeyType!=='ed25519'||issuer.privateKey.type!=='private'||typeof issuer.keyId!=='string')throw Error('invalid revocation service');
 async function one(sql,args){const r=await query(sql,args);if(r?.rows?.length!==1)throw Error('invalid executor response');return r.rows[0].result}
 async function expose(kind,id){return hex(id)&&await one('select knowledge.register_revocation_exposure($1,$2,$3,$4) as result',[app,generation,kind,id])===true}
 return Object.freeze({
  async retrieve(op,q){try{
   if(!['get','search','traverse'].includes(op))return no();
   const r=await graph.call(op,q);if(r?.state!=='ok'||r.synthetic!==true||r.publishable!==false)return no();
   const exposures=[];
   if(op==='get')exposures.push(['revision',r.item?.revisionId]);
   if(op==='search')for(const x of r.items)exposures.push(['revision',x.revisionId]);
   if(op==='traverse'){exposures.push(['revision',q.revisionId]);for(const e of r.edges)exposures.push(['revision',e.fromRevision],['revision',e.toRevision],['edge',e.reviewReceipt]);}
   for(const [k,id] of exposures)if(!await expose(k,id))return no();
   return r;
  }catch{return no()}},
  async page({after,limit,nonce}={}){try{
   if(!int(after)||!int(limit)||limit<1||limit>20||!hex(nonce))return no();
   const p=await one('select knowledge.revocation_page($1,$2,$3,$4) as result',[app,generation,after,limit]);
   return p?envelope('page',app,generation,nonce,issuer,p):no();
  }catch{return no()}},
  async ack({sequence,nonce}={}){try{
   if(!int(sequence)||!hex(nonce))return no();
   const n=await one('select knowledge.ack_revocations($1,$2,$3) as result',[app,generation,sequence]);
   const acknowledged=typeof n==='string'?Number(n):n;
   return n!==null&&int(acknowledged)?envelope('ack',app,generation,nonce,issuer,{acknowledged}):no();
  }catch{return no()}}
 });
}
// New async consumer gate. Does not mutate the original Doom catalogue or pretend snapshots are persisted.
export function createRevocationGuard({service,app='doom',generation,checkpointTrust,transferTrust,clock,existingCards=[]}){
 if(!service||!['doom','shine-ai'].includes(app)||!int(generation)||generation<1||typeof clock!=='function'||checkpointTrust?.publicKey?.type!=='public'||checkpointTrust.publicKey.asymmetricKeyType!=='ed25519')throw Error('invalid guard');
 const standalone=JSON.parse(JSON.stringify(existingCards)),items=new Map(),revoked=new Set(),edges=new Set();let through=0,checkpoint=null,lastTime=-1,busy=false;
 const now=()=>{const t=clock();if(!int(t)||t<lastTime){checkpoint=null;return null}lastTime=t;return t};
 const nonce=()=>randomBytes(32).toString('hex');
 const fail=()=>{checkpoint=null;return {state:'held',synthetic:true,publishable:false}};
 async function syncInner(){
  checkpoint=null;let t=now();if(t===null)return fail();
  for(let page=0;page<5;page++){
   const n=nonce(),raw=await service.page({after:through,limit:20,nonce:n}),p=authentic(raw,'page',app,generation,n,checkpointTrust);t=now();
   if(t===null||!exact(p,'app,generation,after,through,head,events,checkedAt,checkpointUntil,synthetic')||p.app!==app||p.generation!==generation||p.synthetic!==true||p.after!==through||!int(p.through)||!int(p.head)||p.head<p.through||!Array.isArray(p.events)||p.events.length>20||p.through!==through+p.events.length||!int(p.checkedAt)||p.checkedAt>t||t-p.checkedAt>=60000)return fail();
   let expected=through;
   for(const e of p.events)if(!exact(e,'sequence,kind,externalId,reason')||e.sequence!==++expected||!['revision','edge'].includes(e.kind)||!hex(e.externalId)||e.reason!=='eligibility-lost')return fail();
   for(const e of p.events)(e.kind==='revision'?revoked:edges).add(e.externalId);
   through=p.through;
   if(p.checkpointUntil!==null){
    if(p.through!==p.head||!int(p.checkpointUntil)||p.checkpointUntil<=t||p.checkpointUntil>p.checkedAt+60000)return fail();
    const a=nonce(),ack=authentic(await service.ack({sequence:through,nonce:a}),'ack',app,generation,a,checkpointTrust);t=now();
    if(t===null||!exact(ack,'acknowledged')||!int(ack.acknowledged)||ack.acknowledged<through||p.checkpointUntil<=t)return fail();
    checkpoint={through,validUntil:p.checkpointUntil};return {state:'synced',through,synthetic:true,publishable:false};
   }
   if(p.through===p.head||!p.events.length)return fail();
  }
  return fail();
 }
 async function exclusive(fn){if(busy)return fail();busy=true;try{return await fn()}catch{return fail()}finally{busy=false}}
 function eligible(t){return t!==null&&checkpoint!==null&&checkpoint.through===through&&checkpoint.validUntil>t}
 return Object.freeze({
  sync:()=>exclusive(syncInner),
  importOne:q=>exclusive(async()=>{
   if((await syncInner()).state!=='synced')return fail();
   const r=await service.retrieve('get',q),raw=r?.item;
   if(r?.state!=='ok'||!raw||raw.revisionId!==q.revisionId||raw.contentHash!==q.contentHash||raw.canonicalKey!==q.canonicalKey)return fail();
   const p=transferTrust?verifySyntheticTransfer(raw,{app,generation,keyId:transferTrust.keyId},transferTrust.publicKey):null;
   if(!p||(await syncInner()).state!=='synced'||!eligible(now())||revoked.has(p.revisionId)||p.validUntil<=lastTime)return fail();
   if(items.has(p.revisionId))return {state:'duplicate',publishable:false};
   if(items.size>=1000||[...items.values()].some(x=>x.canonicalKey===p.canonicalKey))return fail();
   items.set(p.revisionId,p);return {state:'staged',synthetic:true,publishable:false};
  }),
  preview:()=>{const t=now();return eligible(t)?JSON.parse(JSON.stringify([...items.values()].filter(x=>x.validUntil>t&&!revoked.has(x.revisionId)))):[]},
  standalone:()=>JSON.parse(JSON.stringify(standalone)),
  state:()=>({through,revoked:[...revoked],withdrawnEdges:[...edges],synthetic:true,publishable:false})
 });
}
