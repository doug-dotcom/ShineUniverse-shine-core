// Offline synthetic correction-intake adapter. Executors are trusted and separate.
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const key=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9-]{0,79}$/.test(x);
export function createCorrectionIntakeAdapter({ingestQuery,queueQuery}){
 if(typeof ingestQuery!=='function'||typeof queueQuery!=='function')throw Error('separate trusted correction executors required');
 async function one(query,sql,args){const r=await query(sql,args);if(r?.rows?.length!==1)throw Error('invalid correction response');return r.rows[0].result}
 return Object.freeze({
  request:async({predecessorId,sourceId,rightsId,expectedHash,queuePrincipal,reason})=>{
   if(![predecessorId,sourceId,rightsId].every(uuid)||!hex(expectedHash)||typeof queuePrincipal!=='string'||!/^[a-z][a-z0-9_]{0,62}$/.test(queuePrincipal)||typeof reason!=='string'||!reason.trim()||reason.length>1000)throw Error('invalid correction intent');
   const r=await one(ingestQuery,'select knowledge.request_correction($1::uuid,$2::uuid,$3::uuid,$4,$5::name,$6) as result',[predecessorId,sourceId,rightsId,expectedHash,queuePrincipal,reason]);
   if(!uuid(r))throw Error('invalid correction id');return r;
  },
  submit:async({intentId,idempotencyKey,paidBudget=0})=>{
   if(!uuid(intentId)||!key(idempotencyKey)||paidBudget!==0)throw Error('invalid correction submission');
   const r=await one(queueQuery,'select row_to_json(j) as result from knowledge.submit_correction($1::uuid,$2,$3) j',[intentId,idempotencyKey,paidBudget]);
   if(!r||r.correction_id!==intentId||!uuid(r.id))throw Error('invalid correction job');return r;
  }
 });
}
