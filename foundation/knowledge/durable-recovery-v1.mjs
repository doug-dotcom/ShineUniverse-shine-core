import {createHash,randomBytes,sign,verify} from 'node:crypto';
// Offline recovery authority; signing key is independently configured, never a response-supplied key.
const int=x=>Number.isSafeInteger(x)&&x>=0,hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===k.split(',').sort().join(',');
const zero='0'.repeat(64),held=()=>({state:'held',synthetic:true,publishable:false});
function canonical(x){if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x)}
const digest=x=>createHash('sha256').update(canonical(x),'utf8').digest('hex');
function seal(body,issuer){return {body,signature:sign(null,Buffer.from(canonical(body)),issuer.privateKey).toString('hex')}}
function open(e,trust){try{if(!exact(e,'body,signature')||typeof e.signature!=='string'||!/^[0-9a-f]{128}$/.test(e.signature)||trust?.publicKey?.type!=='public'||trust.publicKey.asymmetricKeyType!=='ed25519'||e.body?.keyId!==trust.keyId)return null;return verify(null,Buffer.from(canonical(e.body)),trust.publicKey,Buffer.from(e.signature,'hex'))?e.body:null}catch{return null}}
const nonce=()=>randomBytes(32).toString('hex');
export function recoveryManifest(db,generation,principal){
 if(!exact(db,'pages,acks,snapshots')||![db.pages,db.acks,db.snapshots].every(Array.isArray)||db.pages.length+db.acks.length+db.snapshots.length>600)throw Error('recovery history bound');
 const ids=new Set();let through=0;
 const pages=db.pages.map((p,i)=>{if(p.generation!==generation||p.principal!==principal||p.ordinal!==i+1||p.after_seq!==through||!int(p.through_seq)||p.through_seq<through||ids.has(p.id))throw Error('history sequence');ids.add(p.id);through=p.through_seq;return digest(p)});
 const acks=db.acks.map(a=>{if(a.generation!==generation||a.principal!==principal||!ids.has(a.page_id))throw Error('ack scope');return digest(a)}).sort();
 const snapshots=db.snapshots.map(s=>{if(s.generation!==generation||s.principal!==principal)throw Error('snapshot scope');return digest(s)}).sort();
 if(new Set(acks).size!==acks.length||new Set(snapshots).size!==snapshots.length)throw Error('duplicate manifest row');
 return {pages,acks,snapshots,through};
}
const validManifest=m=>exact(m,'pages,acks,snapshots,through')&&int(m.through)&&[m.pages,m.acks,m.snapshots].every(a=>Array.isArray(a)&&a.every(hex)&&new Set(a).size===a.length)&&m.pages.length+m.acks.length+m.snapshots.length<=600;
const empty=m=>m.pages.length===0&&m.acks.length===0&&m.snapshots.length===0&&m.through===0;
function extendsManifest(old,m){return m.through>=old.through&&old.pages.every((h,i)=>m.pages[i]===h)&&old.acks.every(h=>m.acks.includes(h))&&old.snapshots.every(h=>m.snapshots.includes(h))}
export function verifyRecoveryAnchor(e,{generation,principal,trust}){
 const b=open(e,trust);return exact(b,'contract,app,generation,principal,serial,previousHash,stateHash,through,manifest,keyId,synthetic,publishable')&&b.contract==='ske-doom-recovery-v1'&&b.app==='doom'&&b.generation===generation&&b.principal===principal&&int(b.serial)&&b.serial>0&&hex(b.previousHash)&&hex(b.stateHash)&&validManifest(b.manifest)&&b.stateHash===digest(b.manifest)&&b.through===b.manifest.through&&b.synthetic===true&&b.publishable===false?b:null;
}
export function createRecoveryAuthority({query,generation,principal,issuer,trust,clock=Date.now}){
 if(typeof query!=='function'||!int(generation)||generation<1||typeof principal!=='string'||issuer?.privateKey?.type!=='private'||issuer.privateKey.asymmetricKeyType!=='ed25519'||issuer.keyId!==trust?.keyId)throw Error('invalid authority');
 const scope={generation,principal,trust};
 const one=async(sql,args)=>{const r=await query(sql,args);if(r?.rows?.length!==1)throw Error('anchor response');return r.rows[0].result};
 const load=async()=>{const e=await one('select knowledge.recovery_anchor_load($1,$2) as result',['doom',generation]);if(e!==null&&!verifyRecoveryAnchor(e,scope))throw Error('invalid persisted authority anchor');return e};
 return Object.freeze({
 async read(challenge){if(!hex(challenge))throw Error('challenge');const anchor=await load();return seal({contract:'ske-recovery-read-v1',app:'doom',generation,principal,nonce:challenge,anchor,issuedAt:clock(),keyId:issuer.keyId},issuer)},
 async advance(expected,m){
  if(!validManifest(m))throw Error('manifest');
  const previous=await load(),b=previous===null?null:verifyRecoveryAnchor(previous,scope);
  if((b?.stateHash??zero)!==expected.stateHash||(b?.serial??0)!==expected.serial||b&&!extendsManifest(b.manifest,m)||!b&&!empty(m))throw Error('anchor conflict');
  if(b&&b.stateHash===digest(m))return previous;
  const next=seal({contract:'ske-doom-recovery-v1',app:'doom',generation,principal,serial:(b?.serial??0)+1,previousHash:b?.stateHash??zero,stateHash:digest(m),through:m.through,manifest:m,keyId:issuer.keyId,synthetic:true,publishable:false},issuer);
  if(!verifyRecoveryAnchor(next,scope)||await one('select knowledge.recovery_anchor_commit($1,$2,$3::jsonb) as result',['doom',generation,JSON.stringify(next)])!==true)throw Error('anchor CAS denied');return next;
 }
 });
}
// Wrap actual durable consumer. Only the independently validated core may advance an anchor.
// Bootstrap requires an empty store; a nonempty unanchored store remains held.
export function createAnchoredDoomConsumer({consumer,store,authority,generation,principal,trust,clock=Date.now,minimumSerial=0}){
 if(!consumer||!store||!authority||!int(minimumSerial))throw Error('invalid recovery consumer');
 let busy=false,ready=false,lastSerial=minimumSerial,lastHash=null;
 const scope={generation,principal,trust};
 async function current(){
  const n=nonce(),r=open(await authority.read(n),trust),t=clock();
  if(!exact(r,'contract,app,generation,principal,nonce,anchor,issuedAt,keyId')||r.contract!=='ske-recovery-read-v1'||r.app!=='doom'||r.generation!==generation||r.principal!==principal||r.nonce!==n||!int(r.issuedAt)||!int(t)||r.issuedAt>t||t-r.issuedAt>30000)throw Error('fresh authority required');
  const b=r.anchor===null?null:verifyRecoveryAnchor(r.anchor,scope);
  if(r.anchor!==null&&!b||!b&&lastSerial>0||b&&b.serial<lastSerial||b&&b.serial===lastSerial&&lastHash!==null&&b.stateHash!==lastHash)throw Error('authority rollback');
  if(b){lastSerial=b.serial;lastHash=b.stateHash}return b;
 }
 async function load(){return recoveryManifest(await store.load(),generation,principal)}
 async function ensure(){
  let b=await current(),m=await load();
  if(!b){if(!empty(m))throw Error('unanchored history');const e=await authority.advance({serial:0,stateHash:zero},m);b=verifyRecoveryAnchor(e,scope);if(!b)throw Error('bootstrap denied');b=await current();}
  if(!b||!extendsManifest(b.manifest,m))throw Error('consumer history rollback');return {b,m};
 }
 async function run(kind,args){if(busy)return held();busy=true;ready=false;
  try{
   const {b,m}=await ensure();
   // Interrupted writes may extend the old anchor; only a full core sync may reconcile them.
   if(kind!=='sync'&&digest(m)!==b.stateHash)return held();
   const r=await consumer[kind](...args);
   if(!['synced','staged','duplicate'].includes(r?.state))return held();
   const after=await load();if(!extendsManifest(b.manifest,after))return held();
   const e=await authority.advance({serial:b.serial,stateHash:b.stateHash},after),next=verifyRecoveryAnchor(e,scope);
   if(!next||next.stateHash!==digest(after)||next.serial<b.serial)return held();
   const latest=await current();if(!latest||latest.serial!==next.serial||latest.stateHash!==next.stateHash)return held();
   ready=true;return r;
  }catch{return held()}finally{busy=false}
 }
 return Object.freeze({
 sync:()=>run('sync',[]),importOne:(...args)=>run('importOne',args),
 async preview(){try{if(busy||!ready)return [];const {b,m}=await ensure();if(digest(m)!==b.stateHash)return [];const cards=await consumer.preview();const latest=await current();return latest?.serial===b.serial&&latest.stateHash===b.stateHash&&digest(await load())===b.stateHash?cards:[]}catch{ready=false;return []}},
 standalone:()=>consumer.standalone()
 });
}
