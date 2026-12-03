import {sign,verify,randomBytes} from 'node:crypto';
import {openSync,closeSync,readFileSync,writeFileSync,fsyncSync,renameSync,unlinkSync} from 'node:fs';
import {dirname} from 'node:path';
import {verifyRecoveryAnchor} from './durable-recovery-v1.mjs';
// Offline external floor. Trusted operator controls directory and keys, outside restored database.
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===k.split(',').sort().join(',');
const int=x=>Number.isSafeInteger(x)&&x>=0,hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const zero='0'.repeat(64);
function canonical(x){if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x)}
const seal=(b,issuer)=>({body:b,signature:sign(null,Buffer.from(canonical(b)),issuer.privateKey).toString('hex')});
function open(e,trust){try{if(!exact(e,'body,signature')||typeof e.signature!=='string'||!/^[a-f0-9]{128}$/.test(e.signature)||e.body?.keyId!==trust.keyId||trust.publicKey?.type!=='public'||trust.publicKey.asymmetricKeyType!=='ed25519')return null;return verify(null,Buffer.from(canonical(e.body)),trust.publicKey,Buffer.from(e.signature,'hex'))?e.body:null}catch{return null}}
function extendsManifest(a,b){return b.through>=a.through&&a.pages.every((h,i)=>b.pages[i]===h)&&a.acks.every(h=>b.acks.includes(h))&&a.snapshots.every(h=>b.snapshots.includes(h))}
export function createExternalRecoveryFloor({path,generation,principal,issuer,trust,anchorTrust}){
 if(typeof path!=='string'||!path.startsWith('/')||!int(generation)||generation<1||typeof principal!=='string'||issuer?.privateKey?.type!=='private'||issuer.privateKey.asymmetricKeyType!=='ed25519'||issuer.keyId!==trust?.keyId||trust.keyId===anchorTrust?.keyId)throw Error('invalid floor configuration');
 const scope={generation,principal,trust:anchorTrust};
 const anchor=e=>{if(e===null)return null;const b=verifyRecoveryAnchor(e,scope);if(!b)throw Error('invalid anchor');return b};
 function body(e){const b=open(e,trust);if(!exact(b,'contract,app,generation,principal,epoch,anchor,keyId,synthetic,publishable')||b.contract!=='ske-external-recovery-floor-v1'||b.app!=='doom'||b.generation!==generation||b.principal!==principal||!int(b.epoch)||b.epoch<1||b.synthetic!==true||b.publishable!==false)throw Error('external floor invalid');anchor(b.anchor);return b}
 function read(){return body(JSON.parse(readFileSync(path,'utf8')))}
 function write(b){const e=seal(b,issuer);body(e);const tmp=path+'.'+randomBytes(12).toString('hex')+'.tmp';let fd;
  try{fd=openSync(tmp,'wx',0o600);writeFileSync(fd,JSON.stringify(e));fsyncSync(fd);closeSync(fd);fd=undefined;renameSync(tmp,path);const dir=openSync(dirname(path),'r');try{fsyncSync(dir)}finally{closeSync(dir)}}finally{if(fd!==undefined)closeSync(fd);try{unlinkSync(tmp)}catch{}}
  return b;
 }
 function locked(fn){const fd=openSync(path+'.lock','wx',0o600);try{return fn()}finally{closeSync(fd);unlinkSync(path+'.lock')}}
 function compare(old,e,allowNext){
  const a=anchor(old.anchor),b=anchor(e);
  if(!a){if(!b)return;if(!allowNext||b.serial!==1||b.previousHash!==zero||b.through!==0||b.manifest.pages.length+b.manifest.acks.length+b.manifest.snapshots.length!==0)throw Error('floor bootstrap conflict');return}
  if(!b||b.serial<a.serial)throw Error('external rollback');
  if(b.serial===a.serial){if(canonical(e)!==canonical(old.anchor))throw Error('external fork');return}
  if(!allowNext||b.serial!==a.serial+1||b.previousHash!==a.stateHash||!extendsManifest(a.manifest,b.manifest))throw Error('unreconciled recovery fork');
 }
 return Object.freeze({
  // Explicit one-time initialization; never silently replace a missing or invalid floor.
  initialize(){return locked(()=>{const fd=openSync(path,'wx',0o600);closeSync(fd);return write({contract:'ske-external-recovery-floor-v1',app:'doom',generation,principal,epoch:1,anchor:null,keyId:issuer.keyId,synthetic:true,publishable:false})})},
  read,
  observe(epoch,e){return locked(()=>{const old=read();if(old.epoch!==epoch)throw Error('stale recovery epoch');compare(old,e,true);return canonical(old.anchor)===canonical(e)?old:write({...old,anchor:e})})},
  // Operator may fence old processes only against exactly matching current signed anchor.
  advanceEpoch(epoch,e){return locked(()=>{const old=read();if(old.epoch!==epoch||!old.anchor)throw Error('epoch conflict');compare(old,e,false);return write({...old,epoch:epoch+1})})}
 });
}
export function createExternallyFencedAuthority({authority,floor,generation,principal,anchorTrust,epoch,clock=Date.now}){
 if(!authority||!floor||!int(epoch)||epoch<1)throw Error('invalid fenced authority');
 const validateRead=(r,n)=>{const b=open(r,anchorTrust),t=clock();if(!exact(b,'contract,app,generation,principal,nonce,anchor,issuedAt,keyId')||b.contract!=='ske-recovery-read-v1'||b.app!=='doom'||b.generation!==generation||b.principal!==principal||b.nonce!==n||!hex(n)||!int(b.issuedAt)||!int(t)||b.issuedAt>t||t-b.issuedAt>30000)throw Error('untrusted authority read');return b};
 async function read(n){if(floor.read().epoch!==epoch)throw Error('stale recovery epoch');const r=await authority.read(n),b=validateRead(r,n);floor.observe(epoch,b.anchor);return r}
 return Object.freeze({read,async advance(expected,manifest){
  const n=randomBytes(32).toString('hex'),r=validateRead(await read(n),n),b=r.anchor?.body;
  if((b?.serial??0)!==expected.serial||(b?.stateHash??zero)!==expected.stateHash)throw Error('external CAS conflict');
  const next=await authority.advance(expected,manifest);floor.observe(epoch,next);return next;
 }});
}
