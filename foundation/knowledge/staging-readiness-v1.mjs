import {createHash,sign,verify} from 'node:crypto';
// Offline only. No registration, credential issuance, route activation or production release API.
export const stagingGates=Object.freeze(['identity','registry','permissions','defence','audit','executor','reviewer-trust','recovery-trust','monitoring','rollback']);
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===k.split(',').sort().join(',');
const int=x=>Number.isSafeInteger(x)&&x>=0,hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x),sha=x=>typeof x==='string'&&/^[0-9a-f]{40}$/.test(x);
function canonical(x){if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x)}
export function signStagingEvidence(body,key){
 if(key?.type!=='private'||key.asymmetricKeyType!=='ed25519')throw Error('invalid synthetic key');
 return {body,signature:sign(null,Buffer.from(canonical(body)),key).toString('hex')};
}
function valid(e,{head,appId,trust,now}){
 try{
 const b=e?.body;
 if(!exact(e,'body,signature')||!exact(b,'contract,head,appId,environment,gate,evidenceHash,observedAt,expiresAt,keyId,synthetic,publishable')||b.contract!=='ske-staging-evidence-v1'||b.head!==head||b.appId!==appId||b.environment!=='disposable-ci'||!stagingGates.includes(b.gate)||!hex(b.evidenceHash)||!int(b.observedAt)||!int(b.expiresAt)||b.observedAt>now||b.expiresAt<=now||b.expiresAt-b.observedAt>300000||b.synthetic!==true||b.publishable!==false||typeof e.signature!=='string'||!/^[0-9a-f]{128}$/.test(e.signature))return false;
 const k=trust(b.keyId);
 return k?.active===true&&k.synthetic===true&&k.gate===b.gate&&k.publicKey?.type==='public'&&k.publicKey.asymmetricKeyType==='ed25519'&&verify(null,Buffer.from(canonical(b)),k.publicKey,Buffer.from(e.signature,'hex'));
 }catch{return false}
}
const denied=(reasons)=>({state:'held',reasons,productionState:'HOLD',liveRegistration:false,publishable:false,synthetic:true});
export function evaluateStagingPrerequisites({head,appId,evidence,trust,observations,clock=Date.now}){
 const now=clock();
 if(!sha(head)||typeof appId!=='string'||!/^shine\.[a-z0-9-]+$/.test(appId)||!int(now)||typeof trust!=='function'||!Array.isArray(evidence)||evidence.length!==stagingGates.length||!exact(observations,'environment,isolated,routeRegistered,credentialActive,sessionActive,policyState,auditHealthy,executorIsolated,reviewerTrusted,recoveryCurrent,monitoringHealthy,rollbackReady')||observations.environment!=='disposable-ci'||observations.isolated!==true||observations.routeRegistered!==false)return denied(['invalid-isolation-or-evidence']);
 const gates=new Set(),issuers=new Set(),fingerprints=new Set();
 for(const e of evidence){if(!valid(e,{head,appId,trust,now})||gates.has(e.body.gate)||issuers.has(e.body.keyId))return denied(['invalid-or-duplicate-attestation']);const fp=createHash('sha256').update(trust(e.body.keyId).publicKey.export({type:'spki',format:'der'})).digest('hex');if(fingerprints.has(fp))return denied(['shared-attestation-key']);fingerprints.add(fp);gates.add(e.body.gate);issuers.add(e.body.keyId)}
 const failures=[];
 for(const k of ['credentialActive','sessionActive','auditHealthy','executorIsolated','reviewerTrusted','recoveryCurrent','monitoringHealthy','rollbackReady'])if(observations[k]!==true)failures.push(k);
 if(observations.policyState!=='admit')failures.push('defence');
 return failures.length?denied(failures):{state:'offline-admitted',synthetic:true,publishable:false,productionState:'HOLD',liveRegistration:false};
}
// All dependencies are server-owned; request may only carry a named fixture operation and arguments.
export function createOfflineStagingGate({head,appId,trust,readEvidence,observe,operations,clock=Date.now}){
 if(!operations||typeof readEvidence!=='function'||typeof observe!=='function'||Object.values(operations).some(v=>typeof v!=='function'))throw Error('invalid staging dependencies');
 const fixed=new Map(Object.entries(operations));
 const assess=async()=>evaluateStagingPrerequisites({head,appId,trust,evidence:await readEvidence(),observations:await observe(),clock});
 return Object.freeze({
  async run(request){
   try{
    if(!exact(request,'environment,operation,args')||request.environment!=='disposable-ci'||!fixed.has(request.operation)||!Array.isArray(request.args)||Buffer.byteLength(JSON.stringify(request.args))>20000)return denied(['invalid-offline-request']);
    const args=JSON.parse(JSON.stringify(request.args)),pre=await assess();
    if(pre.state!=='offline-admitted')return pre;
    const result=await fixed.get(request.operation)(...args);
    const post=await assess();if(post.state!=='offline-admitted')return post;
    if(!result||result.state==='unavailable'||result.state==='held'||result.publishable!==false||result.synthetic!==true)return denied(['operation-unavailable']);
    return {...pre,result};
   }catch{return denied(['dependency-unavailable'])}
  }
 });
}

 // Conservative offline operational observation; threshold values are proposed, not hosted SLA.
export function evaluateStagingMonitoring(m,now=Date.now()){
 if(!exact(m,'observedAt,unmatchedAdmissions,oldestPendingMs,revocationPending,checkpointExpired,recoveryMismatch,capacityHold')||!int(now)||!int(m.observedAt)||m.observedAt>now||now-m.observedAt>30000||!int(m.unmatchedAdmissions)||!int(m.oldestPendingMs)||typeof m.revocationPending!=='boolean'||typeof m.checkpointExpired!=='boolean'||typeof m.recoveryMismatch!=='boolean'||typeof m.capacityHold!=='boolean')return false;
 return m.unmatchedAdmissions===0&&m.oldestPendingMs===0&&!m.revocationPending&&!m.checkpointExpired&&!m.recoveryMismatch&&!m.capacityHold;
}
