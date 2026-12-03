import {sign,verify} from 'node:crypto';
// Offline v2 feed. No live route or key provisioning. The query is a trusted scoped executor.
const int=x=>Number.isSafeInteger(x)&&x>=0,hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===k.split(',').sort().join(',');
const no=()=>({state:'unavailable',synthetic:true,publishable:false});
function canonical(x){if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x)}
function seal(body,issuer){return {body,signature:sign(null,Buffer.from(canonical(body),'utf8'),issuer.privateKey).toString('hex')}}
function open(e,trust){try{if(!exact(e,'body,signature')||typeof e.signature!=='string'||!/^[0-9a-f]{128}$/.test(e.signature)||trust?.publicKey?.type!=='public'||trust.publicKey.asymmetricKeyType!=='ed25519'||e.body?.keyId!==trust.keyId)return null;return verify(null,Buffer.from(canonical(e.body),'utf8'),trust.publicKey,Buffer.from(e.signature,'hex'))?e.body:null}catch{return null}}
function cursorBody(e,app,generation,trust,t){
 const b=open(e,trust);
 return exact(b,'contract,app,generation,after,ceiling,issuedAt,expiresAt,keyId')&&b.contract==='ske-revocation-cursor-v2'&&b.app===app&&b.generation===generation&&int(b.after)&&int(b.ceiling)&&b.after<b.ceiling&&int(b.issuedAt)&&int(b.expiresAt)&&b.issuedAt<=t&&b.expiresAt>t&&b.expiresAt-b.issuedAt<=30000?b:null;
}
function validPage(p,app,generation,after,limit,ceiling,t){
 if(!exact(p,'app,generation,after,through,head,currentHead,pending,events,checkedAt,checkpointUntil,synthetic')||p.app!==app||p.generation!==generation||p.synthetic!==true||p.after!==after||!int(p.through)||!int(p.head)||!int(p.currentHead)||p.currentHead<p.head||p.head<p.through||p.through<after||ceiling!==null&&p.head!==ceiling||typeof p.pending!=='boolean'||!Array.isArray(p.events)||p.events.length>limit||p.through!==after+p.events.length||p.through<p.head&&p.events.length!==limit||!int(p.checkedAt)||p.checkedAt>t||t-p.checkedAt>=60000)return false;
 if(!p.events.every((e,i)=>exact(e,'sequence,kind,externalId,reason')&&e.sequence===after+i+1&&['revision','edge'].includes(e.kind)&&hex(e.externalId)&&e.reason==='eligibility-lost'))return false;
 return p.checkpointUntil===null||(!p.pending&&p.through===p.head&&p.head===p.currentHead&&int(p.checkpointUntil)&&p.checkpointUntil>t&&p.checkpointUntil<=p.checkedAt+60000);
}
export function verifyScalablePage(envelope,{app,generation,after,limit,nonce,cursor=null,trust,clock=Date.now}){
 try{
 const t=clock(),c=cursor===null?null:cursorBody(cursor,app,generation,trust,t),b=open(envelope,trust);
 if(!int(t)||!hex(nonce)||!int(after)||!int(limit)||limit<1||limit>20||cursor!==null&&(!c||c.after!==after)||!exact(b,'contract,app,generation,nonce,keyId,page,nextCursor')||b.contract!=='ske-revocation-page-v2'||b.app!==app||b.generation!==generation||b.nonce!==nonce||!validPage(b.page,app,generation,after,limit,c?.ceiling??null,t))return null;
 const p=b.page,n=b.nextCursor===null?null:cursorBody(b.nextCursor,app,generation,trust,t);
 if(p.through<p.head?(!n||n.after!==p.through||n.ceiling!==p.head):b.nextCursor!==null)return null;
 return b;
 }catch{return null}
}
export function createScalableRevocationFeed({query,app,generation,issuer,cursorTrust,clock=Date.now}){
 if(typeof query!=='function'||!['doom','shine-ai'].includes(app)||!int(generation)||generation<1||issuer?.privateKey?.type!=='private'||issuer.privateKey.asymmetricKeyType!=='ed25519'||issuer.keyId!==cursorTrust?.keyId||cursorTrust?.publicKey?.type!=='public'||cursorTrust.publicKey.asymmetricKeyType!=='ed25519')throw Error('invalid feed configuration');
 async function one(sql,params){const r=await query(sql,params);if(r?.rows?.length!==1)throw Error('invalid executor result');return r.rows[0].result}
 return Object.freeze({
 async page({after,limit,nonce,cursor=null}={}){try{
  const t=clock(),c=cursor===null?null:cursorBody(cursor,app,generation,cursorTrust,t);
  if(!int(t)||!int(after)||!int(limit)||limit<1||limit>20||!hex(nonce)||cursor!==null&&(!c||c.after!==after))return no();
  const p=await one('select knowledge.revocation_page_v2($1,$2,$3,$4,$5) as result',[app,generation,after,limit,c?.ceiling??null]);
  const current=clock();
  if(!validPage(p,app,generation,after,limit,c?.ceiling??null,current))return no();
  const nextCursor=p.through<p.head?seal({contract:'ske-revocation-cursor-v2',app,generation,after:p.through,ceiling:p.head,issuedAt:current,expiresAt:current+30000,keyId:issuer.keyId},issuer):null;
  const result=seal({contract:'ske-revocation-page-v2',app,generation,nonce,keyId:issuer.keyId,page:p,nextCursor},issuer);
  return verifyScalablePage(result,{app,generation,after,limit,nonce,cursor,trust:cursorTrust,clock})?result:no();
 }catch{return no()}},
 async compact(limit=20){try{if(!int(limit)||limit<1||limit>100)return null;return await one('select knowledge.compact_revocations($1,$2,$3) as result',[app,generation,limit])}catch{return null}}
 });
}
