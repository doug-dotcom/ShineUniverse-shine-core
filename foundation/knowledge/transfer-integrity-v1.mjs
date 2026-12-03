import {createHash, sign, verify} from 'node:crypto';
// Synthetic transport contract only. Issuer key and consumer trust anchor are supplied separately.
const exact=(x,ks)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===ks.split(',').sort().join(',');
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const str=(x,n)=>typeof x==='string'&&x.trim().length>0&&x.length<=n;
const canon=x=>typeof x==='string'&&/^[a-z0-9-]{1,80}:[a-z0-9-]{1,80}:en-AU:global:general$/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
const fields='canonicalKey,revisionId,contentHash,evidenceHash,summary,claims,attribution,validUntil,synthetic,publishable';
function payloadShape(p){
 if(!exact(p,fields)||!canon(p.canonicalKey)||![p.revisionId,p.contentHash,p.evidenceHash].every(hex)||!str(p.summary,8000)||!str(p.attribution,2000)||!integer(p.validUntil)||p.synthetic!==true||p.publishable!==false||!Array.isArray(p.claims)||p.claims.length<1||p.claims.length>8)throw Error('invalid-payload');
 const claims=p.claims.map(c=>{
  if(!exact(c,'proposition,locator,uncertainty,sourceUri,rightsId,proofHash')||!str(c.proposition,4000)||!str(c.locator,1000)||!str(c.uncertainty,1000)||typeof c.sourceUri!=='string'||!/^https:\/\/example\.invalid\/[a-z0-9/-]{1,160}$/.test(c.sourceUri)||typeof c.rightsId!=='string'||! /^[a-z0-9][a-z0-9-]{0,79}$/.test(c.rightsId)||!hex(c.proofHash))throw Error('invalid-claim');
  return {proposition:c.proposition,locator:c.locator,uncertainty:c.uncertainty,sourceUri:c.sourceUri,rightsId:c.rightsId,proofHash:c.proofHash};
 });
 return {canonicalKey:p.canonicalKey,revisionId:p.revisionId,contentHash:p.contentHash,evidenceHash:p.evidenceHash,summary:p.summary,claims,attribution:p.attribution,validUntil:p.validUntil,synthetic:true,publishable:false};
}
function contentHash(p){
 // Exact verification-v1 candidate serialisation, independently reconstructed from the transferred payload.
 const [domain,,locale,jurisdiction,context]=p.canonicalKey.split(':');
 return sha(JSON.stringify({canonicalKey:p.canonicalKey,domain,locale,jurisdiction,context,summary:p.summary,claims:p.claims,attribution:p.attribution,synthetic:true}));
}
function signedBytes(payload,scope){
 return Buffer.from(JSON.stringify({contract:'ske-synthetic-transfer-v1',app:scope.app,generation:scope.generation,keyId:scope.keyId,payload}), 'utf8');
}
function scopeValid(s){return exact(s,'app,generation,keyId')&&typeof s.app==='string'&&/^[a-z0-9-]{1,80}$/.test(s.app)&&integer(s.generation)&&s.generation>0&&typeof s.keyId==='string'&&/^[a-z0-9-]{1,80}$/.test(s.keyId);}
export function sealSyntheticTransfer(p,scope,privateKey){
 if(!scopeValid(scope)||privateKey?.type!=='private'||privateKey.asymmetricKeyType!=='ed25519')throw Error('invalid-issuer');
 const payload=payloadShape(p);
 if(contentHash(payload)!==payload.contentHash)throw Error('content-hash-mismatch');
 return {...payload,integrity:{contract:'ske-synthetic-transfer-v1',...scope,signature:sign(null,signedBytes(payload,scope),privateKey).toString('hex')}};
}
export function verifySyntheticTransfer(item,scope,publicKey){
 try{
  if(!scopeValid(scope)||publicKey?.type!=='public'||publicKey.asymmetricKeyType!=='ed25519'||!exact(item,fields+',integrity'))return null;
  const {integrity,...p}=item;
  if(!exact(integrity,'contract,app,generation,keyId,signature')||integrity.contract!=='ske-synthetic-transfer-v1'||integrity.app!==scope.app||integrity.generation!==scope.generation||integrity.keyId!==scope.keyId||typeof integrity.signature!=='string'||! /^[0-9a-f]{128}$/.test(integrity.signature))return null;
  const payload=payloadShape(p);
  if(contentHash(payload)!==payload.contentHash||!verify(null,signedBytes(payload,scope),publicKey,Buffer.from(integrity.signature,'hex')))return null;
  return payload;
 }catch{return null;}
}
