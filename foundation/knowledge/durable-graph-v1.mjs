import {verifyIndividualReview} from './signed-review-v1.mjs';
import {createVerificationEngine,canonicalDigest} from './verification-v1.mjs';
import {createGreenKnowledgeAdapter} from './green-reuse-v1.mjs';
import {createKnowledgeGraph} from './graph-retrieval-v1.mjs';
// Trusted scoped database executor only. No live network, registration or publication.
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const canon=x=>typeof x==='string'&&/^[a-z0-9-]{1,80}:[a-z0-9-]{1,80}:en-AU:global:general$/.test(x);
const exact=(x,fields)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===fields.split(',').sort().join(',');
const context={locale:'en-AU',jurisdiction:'global',units:'metric',audience:'public',profile:'general'};
const no=()=>({state:'unavailable',synthetic:true,publishable:false});
export const persistentRevisionId=(id,hash)=>canonicalDigest(JSON.stringify(['ske-db-revision-v1',id,hash]));
export function createDurableGraphAdapter({query,app,generation,audit,transferIssuer=null,includeProvenance=false,reviewerTrust=null}){
 if(typeof query!=='function'||typeof audit!=='function'||!['doom','shine-ai'].includes(app)||!Number.isSafeInteger(generation)||generation<1)throw Error('invalid graph executor');
 async function call(op,q){
  try{
   const common='scope,synthetic,modelBudget,embeddingBudget,context,maxContextBytes,policyGeneration';
   const extra={get:',canonicalKey,revisionId,contentHash',search:',domain,includeChildren,limit,cursor',traverse:',canonicalKey,revisionId,contentHash,depth,limit'};
   if(!Object.hasOwn(extra,op)||!exact(q,common+extra[op])||q.scope!=='public'||q.synthetic!==true||q.modelBudget!==0||q.embeddingBudget!==0||q.policyGeneration!==generation||!exact(q.context,'locale,jurisdiction,units,audience,profile')||Object.keys(context).some(k=>q.context[k]!==context[k])||!Number.isInteger(q.maxContextBytes)||q.maxContextBytes<1||q.maxContextBytes>16384)return no();
   if(op==='search'&&(typeof q.domain!=='string'||! /^[a-z0-9-]{1,80}$/.test(q.domain)||typeof q.includeChildren!=='boolean'||q.cursor!==null||!Number.isInteger(q.limit)||q.limit<1||q.limit>20))return no();
   if(op!=='search'&&(!canon(q.canonicalKey)||!hex(q.revisionId)||!hex(q.contentHash)))return no();
   if(op==='traverse'&&(!Number.isInteger(q.depth)||q.depth<1||q.depth>3||!Number.isInteger(q.limit)||q.limit<1||q.limit>20))return no();
   const result=await query('select knowledge.graph_bundle($1,$2,$3,$4,$5,$6,$7) as result',[app,generation,op==='search'?q.domain:null,op==='search'?q.includeChildren:false,op==='get'?1:20,op==='search'?null:q.canonicalKey,op==='get']);
   const b=result?.rows?.[0]?.result;
   if(result?.rows?.length!==1||!b||b.app!==app||b.generation!==generation||b.synthetic!==true||!Number.isSafeInteger(b.nowMs)||!Array.isArray(b.pins)||b.pins.length>20||!Array.isArray(b.edges)||b.edges.length>100||!Array.isArray(b.domains)||b.domains.length>100)return no();
   const revisions=new Map(),receipts=new Map(),pins=new Map(),byId=new Map(),nodes=[],edges=[],edgeReviews=new Map();
   for(const x of b.pins){
    const p=x.pin;
    if(!p||p.app!==app||p.generation!==generation||!uuid(p.id)||!uuid(p.version_id)||!uuid(p.receipt_id)||!hex(p.content_hash)||!hex(p.evidence_hash)||!hex(p.attestation_hash)||!hex(p.pin_hash)||!Number.isSafeInteger(p.valid_until_ms)||p.valid_until_ms<=b.nowMs||typeof x.evidenceJson!=='string'||canonicalDigest(x.evidenceJson)!==p.evidence_hash)return no();
    const engine=createVerificationEngine({readStaged:()=>({jobState:'staged',author:'ske-synthetic-ingest',candidate:x.candidate}),rights:new Map(),evidence:new Map(),reviewers:new Map(),clock:()=>b.nowMs});
    const record=engine.register(p.version_id);
    if(record.contentHash!==p.content_hash)return no();
    if((reviewerTrust!==null||Object.hasOwn(x,'reviewerReceipt'))&&!verifyIndividualReview(x.reviewerReceipt,{versionId:p.version_id,revisionId:persistentRevisionId(p.version_id,p.content_hash),contentHash:p.content_hash,evidenceHash:p.evidence_hash,attestationHash:p.attestation_hash,receiptId:p.receipt_id,validUntil:p.valid_until_ms},reviewerTrust,b.nowMs))return no();
    const revisionId=persistentRevisionId(p.version_id,p.content_hash),canonicalKey=record.candidate.canonicalKey;
    if(pins.has(app+':'+canonicalKey)||byId.has(p.id))return no();
    const v={...record,id:revisionId};const receipt={id:revisionId,contentHash:p.content_hash,evidenceHash:p.evidence_hash,validUntil:p.valid_until_ms,synthetic:true,publishable:false};
    revisions.set(revisionId,v);receipts.set(revisionId,receipt);
    const pin={app,policyGeneration:generation,canonicalKey,revisionId,contentHash:p.content_hash,evidenceHash:p.evidence_hash,context,synthetic:true,validUntil:p.valid_until_ms};
    pins.set(app+':'+canonicalKey,pin);byId.set(p.id,pin);
    nodes.push({app,canonicalKey,revisionId,contentHash:p.content_hash,domain:record.candidate.domain});
   }
   for(const e of b.edges){
    const a=byId.get(e.from_pin),z=byId.get(e.to_pin);
    if(!a||!z||e.app!==app||e.generation!==generation||!hex(e.edge_hash)||!['related','broader','narrower','analogy'].includes(e.edge_type)||!Number.isSafeInteger(e.valid_until_ms)||e.valid_until_ms<=b.nowMs)return no();
    // Existing graph reviewer key permits lowercase slugs only; hash the durable reviewer identity for its fixture contract.
    const edge={app,from:a.canonicalKey,to:z.canonicalKey,fromRevision:a.revisionId,toRevision:z.revisionId,type:e.edge_type,reviewer:'review-'+canonicalDigest(String(e.reviewer)),reviewReceipt:e.edge_hash,validUntil:e.valid_until_ms,synthetic:true};
    edges.push(edge);edgeReviews.set(edge.reviewReceipt,{...edge,active:true,disposition:'approved'});
   }
   const verification={getRevision:id=>revisions.get(id),status:id=>receipts.has(id)?{state:'synthetic-approved',receipt:receipts.get(id),publishable:false}:{state:'unavailable'}};
   const policies=new Map([[app,{synthetic:true,active:true,publicReuse:true,generation}]]);
   const green=createGreenKnowledgeAdapter({verification,policies,pins,clock:()=>b.nowMs,transferIssuer});
   const sessions=new Map([['scoped-db-executor',{app,synthetic:true,active:true,policyGeneration:generation,validUntil:b.nowMs+1,capabilities:['get','search','traverse']}]]);
   const graph=createKnowledgeGraph({green,policies,sessions,nodes,domains:b.domains,edges,edgeReviews,clock:()=>b.nowMs,audit});
   const out=graph.call('scoped-db-executor',op,q);
   if((includeProvenance||reviewerTrust!==null)&&op==='get'&&out.state==='ok'){
    const row=b.pins.find(x=>persistentRevisionId(x.pin.version_id,x.pin.content_hash)===out.item.revisionId);
    if(!row||canonicalDigest(row.evidenceJson)!==out.item.evidenceHash)return no();
    const result={...out,provenance:row.evidenceJson,...(reviewerTrust!==null?{reviewerReceipt:row.reviewerReceipt}:{})};
    return Buffer.byteLength(JSON.stringify(result),'utf8')<=q.maxContextBytes?result:no();
   }
   // Materialisation is request-scoped. Never expose ephemeral graph cursor/feed as durable.
   if(op==='search'&&out.state==='ok')return {...out,cursor:null};
   return out;
  }catch{return no();}
 }
 return Object.freeze({call});
}
