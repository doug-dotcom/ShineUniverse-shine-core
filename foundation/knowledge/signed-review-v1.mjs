import {createHash,sign,verify} from 'node:crypto';
// Independent trust registry injected by trusted operator, never derived from a received receipt.
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x),int=x=>Number.isSafeInteger(x)&&x>=0;
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===k.split(',').sort().join(',');
const sha=s=>createHash('sha256').update(s).digest('hex');
function canonical(x){if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x)}
export const reviewerFingerprint=key=>sha(key.export({type:'spki',format:'der'}));
function validBody(b){
 return exact(b,'contract,versionId,revisionId,contentHash,evidenceHash,attestationHash,receiptId,receiptHash,author,reviewer,policy,decision,validUntil,keyId,keyGeneration,keyFingerprint,synthetic,publishable')&&b.contract==='ske-individual-review-v1'&&uuid(b.versionId)&&uuid(b.receiptId)&&[b.contentHash,b.evidenceHash,b.attestationHash,b.receiptHash,b.keyFingerprint,b.revisionId].every(hex)&&b.revisionId===sha(JSON.stringify(['ske-db-revision-v1',b.versionId,b.contentHash]))&&typeof b.author==='string'&&b.author.length>0&&typeof b.reviewer==='string'&&b.reviewer.length>0&&b.reviewer!==b.author&&b.policy==='ske-verification-v1'&&b.decision==='approved'&&int(b.validUntil)&&typeof b.keyId==='string'&&/^[a-z0-9-]{1,80}$/.test(b.keyId)&&int(b.keyGeneration)&&b.keyGeneration>0&&b.synthetic===true&&b.publishable===false;
}
export function signIndividualReview(body,privateKey){
 if(!validBody(body)||privateKey?.type!=='private'||privateKey.asymmetricKeyType!=='ed25519')throw Error('invalid review signing input');
 return {body,signature:sign(null,Buffer.from(canonical(body),'utf8'),privateKey).toString('hex')};
}
export function verifyIndividualReview(envelope,expected,trust,now,{historical=false}={}){
 try{
 if(!exact(envelope,'body,signature')||!validBody(envelope.body)||typeof envelope.signature!=='string'||!/^[0-9a-f]{128}$/.test(envelope.signature)||!int(now)||typeof trust!=='function')return false;
 const b=envelope.body;
 if(!expected||!hex(expected.revisionId)||!hex(expected.contentHash)||!hex(expected.evidenceHash)||!int(expected.validUntil)||b.revisionId!==expected.revisionId||b.contentHash!==expected.contentHash||b.evidenceHash!==expected.evidenceHash||b.validUntil<expected.validUntil)return false;
 for(const k of ['versionId','attestationHash','receiptId','receiptHash','reviewer','author'])if(Object.hasOwn(expected,k)&&expected[k]!==b[k])return false;
 const key=trust(b.keyId);
 if(!key||key.synthetic!==true||key.reviewer!==b.reviewer||key.generation!==b.keyGeneration||key.publicKey?.type!=='public'||key.publicKey.asymmetricKeyType!=='ed25519'||reviewerFingerprint(key.publicKey)!==b.keyFingerprint||!int(key.validFrom)||!int(key.validUntil)||key.validFrom>=b.validUntil||key.validUntil<b.validUntil)return false;
 if(!historical&&(key.active!==true||key.revoked===true||key.currentGeneration!==key.generation||now<key.validFrom||now>=key.validUntil||now>=b.validUntil))return false;
 return verify(null,Buffer.from(canonical(b),'utf8'),key.publicKey,Buffer.from(envelope.signature,'hex'));
 }catch{return false}
}
export function createSignedReviewAdapter({reviewQuery,trust,clock=Date.now}){
 if(typeof reviewQuery!=='function'||typeof trust!=='function')throw Error('trusted review executor required');
 const one=async(sql,args)=>{const r=await reviewQuery(sql,args);if(r?.rows?.length!==1)throw Error('review response');return r.rows[0].result};
 return Object.freeze({
  async seal(version,keyId,privateKey){
   if(!uuid(version)||typeof keyId!=='string')throw Error('invalid review id');
   const b=await one('select knowledge.signed_review_body($1::uuid,$2) as result',[version,keyId]);
   const e=signIndividualReview(b,privateKey);
   if(!verifyIndividualReview(e,{revisionId:b.revisionId,contentHash:b.contentHash,evidenceHash:b.evidenceHash,validUntil:b.validUntil},trust,clock()))throw Error('independent signature verification failed');
   if(await one('select knowledge.seal_reviewer_receipt($1::uuid,$2,$3::jsonb) as result',[version,keyId,JSON.stringify(e)])!==true)throw Error('review seal denied');
   return e;
  }
 });
}
