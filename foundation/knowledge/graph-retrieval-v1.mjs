// Offline graph/retrieval candidate. Synthetic sessions and trusted fixture indexes only.
export function createKnowledgeGraph({green,policies,sessions,nodes,domains,edges,edgeReviews,clock,audit}){
 const clone=x=>JSON.parse(JSON.stringify(x));
 const exact=(x,s)=>x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).sort().join(",")===s.split(",").sort().join(",");
 const key=x=>typeof x==="string"&&/^[a-z0-9][a-z0-9-]{0,79}$/.test(x);
 const hex=x=>typeof x==="string"&&/^[0-9a-f]{64}$/.test(x);
 const canon=x=>typeof x==="string"&&/^[a-z0-9-]{1,80}:[a-z0-9-]{1,80}:en-AU:global:general$/.test(x);
 const context={locale:"en-AU",jurisdiction:"global",units:"metric",audience:"public",profile:"general"};
 const ops=["discover","search","get","traverse","revocations","ack"];
 const byKey=new Map(),byDomain=new Map(),byApp=new Map(),adj=new Map(),domainByKey=new Map(),children=new Map(),cursors=new Map(),feeds=new Map();
 let cursorSeq=0;
 if(nodes.length>1000||domains.length>100||edges.length>4000)throw Error("index-limit");
 for(const d of domains){
  if(!exact(d,"key,parent")||!key(d.key)||d.parent!==null&&!key(d.parent)||domainByKey.has(d.key))throw Error("invalid-domain");
  domainByKey.set(d.key,clone(d));
 }
 for(const d of domainByKey.values()){
  let p=d.parent,seen=new Set([d.key]),depth=0;
  while(p!==null){if(seen.has(p)||!domainByKey.has(p)||++depth>8)throw Error("domain-cycle-or-depth");seen.add(p);p=domainByKey.get(p).parent;}
  if(d.parent!==null){if(!children.has(d.parent))children.set(d.parent,[]);children.get(d.parent).push(d.key);}
 }
 for(const n of nodes){
  if(!exact(n,"app,canonicalKey,revisionId,contentHash,domain")||!key(n.app)||!canon(n.canonicalKey)||!hex(n.revisionId)||!hex(n.contentHash)||!domainByKey.has(n.domain)||n.canonicalKey.split(":")[0]!==n.domain)throw Error("invalid-node");
  const k=n.app+":"+n.canonicalKey;if(byKey.has(k))throw Error("duplicate-node");
  const item=clone(n);byKey.set(k,item);const d=n.app+":"+n.domain;
  if(!byDomain.has(d))byDomain.set(d,[]);byDomain.get(d).push(item);
  if(!byApp.has(n.app))byApp.set(n.app,[]);byApp.get(n.app).push(item);
 }
 for(const a of [...byDomain.values(),...byApp.values()])a.sort((x,y)=>x.canonicalKey.localeCompare(y.canonicalKey));
 const edgeKeys=new Set();
 for(const e of edges){
  if(!exact(e,"app,from,to,fromRevision,toRevision,type,reviewer,reviewReceipt,validUntil,synthetic")||!key(e.app)||!canon(e.from)||!canon(e.to)||e.from===e.to||!hex(e.fromRevision)||!hex(e.toRevision)||!["related","broader","narrower","analogy"].includes(e.type)||!key(e.reviewer)||!hex(e.reviewReceipt)||!Number.isSafeInteger(e.validUntil)||e.synthetic!==true)throw Error("invalid-edge");
  const id=[e.app,e.from,e.to,e.type].join("|");if(edgeKeys.has(id))throw Error("duplicate-edge");edgeKeys.add(id);
  const k=e.app+":"+e.from;if(!adj.has(k))adj.set(k,[]);adj.get(k).push(clone(e));
 }
 function reviewedEdge(e,t){
  const r=edgeReviews.get(e.reviewReceipt);
  return r?.synthetic===true&&r.active===true&&r.disposition==="approved"&&r.app===e.app&&r.from===e.from&&r.to===e.to&&r.fromRevision===e.fromRevision&&r.toRevision===e.toRevision&&r.type===e.type&&r.reviewer===e.reviewer&&Number.isSafeInteger(r.validUntil)&&r.validUntil>=e.validUntil&&r.validUntil>t;
 }
 function bytes(x){let n=0;for(const ch of JSON.stringify(x)){const p=ch.codePointAt(0);n+=p<=127?1:p<=2047?2:p<=65535?3:4;}return n;}
 const no=()=>({state:"unavailable",synthetic:true,publishable:false});
 function admit(session,op,q){
  const t=clock(),s=sessions.get(session),p=s&&policies.get(s.app);
  if(!Number.isSafeInteger(t)||t<0||!s||s.synthetic!==true||s.active!==true||!Number.isSafeInteger(s.validUntil)||s.validUntil<=t||!p||p.synthetic!==true||p.active!==true||p.publicReuse!==true||!Number.isSafeInteger(p.generation)||s.policyGeneration!==p.generation||q.policyGeneration!==p.generation||q.scope!=="public"||q.synthetic!==true||q.modelBudget!==0||q.embeddingBudget!==0||!exact(q.context,"locale,jurisdiction,units,audience,profile")||Object.keys(context).some(k=>q.context[k]!==context[k])||!Array.isArray(s.capabilities)||!s.capabilities.includes(op)||!Number.isSafeInteger(q.maxContextBytes)||q.maxContextBytes<1||q.maxContextBytes>16384)return null;
  return {app:s.app,t,generation:p.generation,session,sessionUntil:s.validUntil};
 }
 function read(a,n){
  if(!n||n.app!==a.app)return null;
  try{const r=green.reuse(a.app,{scope:"public",synthetic:true,modelBudget:0,embeddingBudget:0,context,maxContextBytes:16384,policyGeneration:a.generation,canonicalKey:n.canonicalKey,revisionId:n.revisionId,contentHash:n.contentHash});
   return r.state==="synthetic-hit"&&r.payload?.revisionId===n.revisionId&&r.payload?.contentHash===n.contentHash&&r.payload?.canonicalKey===n.canonicalKey&&r.payload.synthetic===true&&r.payload.publishable===false&&Number.isSafeInteger(r.payload.validUntil)&&r.payload.validUntil>a.t?r.payload:null;
  }catch{return null;}
 }
 function feed(a){if(!feeds.has(a.app))feeds.set(a.app,{seen:new Map(),events:[],ack:0,delivered:0,lastTime:a.t});return feeds.get(a.app);}
 function refresh(a){
  const f=feed(a);if(a.t<f.lastTime)return null;f.lastTime=a.t;
  for(const [id,s] of f.seen){if(s.invalid)continue;
   const n=byKey.get(a.app+":"+s.key);
   if(s.generation!==a.generation||s.validUntil<=a.t||!n||n.revisionId!==id||!read(a,n)){
    s.invalid=true;f.events.push({sequence:f.events.length+1,revisionId:id,reason:"eligibility-lost",synthetic:true});
   }
  }return f;
 }
 function remember(a,payloads){
  const f=refresh(a);if(!f)return false;
  for(const p of payloads){const old=f.seen.get(p.revisionId);if(old?.invalid||old&&old.generation!==a.generation)return false;}
  if(f.seen.size+payloads.filter(p=>!f.seen.has(p.revisionId)).length>1000)return false;
  for(const p of payloads){const old=f.seen.get(p.revisionId);f.seen.set(p.revisionId,{key:p.canonicalKey,generation:a.generation,validUntil:Math.min(old?.validUntil??p.validUntil,p.validUntil),invalid:false});}return true;
 }
 function finish(a,op,result,payloads=[],max=16384){
  if(bytes(result)>max)return no();
  try{if(audit({app:a.app,operation:op,generation:a.generation,result:result.state,synthetic:true})!==true)return no();}catch{return no();}
  if(payloads.length&&!remember(a,payloads))return no();
  return clone(result);
 }
 function call(session,op,q){
  const common="scope,synthetic,modelBudget,embeddingBudget,context,maxContextBytes,policyGeneration";
  const extra={discover:"",search:",domain,includeChildren,limit,cursor",get:",canonicalKey,revisionId,contentHash",traverse:",canonicalKey,revisionId,contentHash,depth,limit",revocations:",after,limit",ack:",sequence"};
  if(!ops.includes(op)||!exact(q,common+extra[op]))return no();
  const a=admit(session,op,q);if(!a)return no();
  const f=refresh(a);if(!f)return no();
  const bound=Number.isInteger(q.limit)&&q.limit>=1&&q.limit<=20;
  if(op==="discover")return finish(a,op,{state:"ok",operations:ops.filter(x=>sessions.get(session).capabilities.includes(x)),synthetic:true,publishable:false},[],q.maxContextBytes);
  if(op==="get"||op==="traverse"){
   if(!canon(q.canonicalKey)||!hex(q.revisionId)||!hex(q.contentHash))return no();
   const n=byKey.get(a.app+":"+q.canonicalKey);if(!n||n.revisionId!==q.revisionId||n.contentHash!==q.contentHash)return no();
   const root=read(a,n);if(!root||f.seen.get(root.revisionId)?.invalid)return no();
   if(op==="get")return finish(a,op,{state:"ok",item:root,synthetic:true,publishable:false},[root],q.maxContextBytes);
   if(!bound||!Number.isInteger(q.depth)||q.depth<1||q.depth>3)return no();
   const seen=new Set([root.canonicalKey]),queue=[{n,p:root,level:0}],out=[],items=[root];let visits=0;
   while(queue.length&&out.length<q.limit&&visits<100){
    const current=queue.shift();if(current.level>=q.depth)continue;
    for(const e of adj.get(a.app+":"+current.n.canonicalKey)??[]){
     if(++visits>100||out.length>=q.limit)break;
     if(!reviewedEdge(e,a.t)||e.validUntil<=a.t||e.fromRevision!==current.p.revisionId||seen.has(e.to))continue;
     const target=byKey.get(a.app+":"+e.to);if(!target||target.revisionId!==e.toRevision)continue;
     const p=read(a,target);if(!p||f.seen.get(p.revisionId)?.invalid)continue;
     seen.add(e.to);items.push(p);out.push({from:e.from,to:e.to,fromRevision:e.fromRevision,toRevision:e.toRevision,type:e.type,reviewReceipt:e.reviewReceipt,reviewer:e.reviewer,kind:"editorial-association",factualProof:false,depth:current.level+1,validUntil:Math.min(e.validUntil,current.p.validUntil,p.validUntil)});
     queue.push({n:target,p,level:current.level+1});
    }
   }
   return finish(a,op,{state:"ok",root:root.canonicalKey,edges:out,synthetic:true,publishable:false},items,q.maxContextBytes);
  }
  if(op==="search"){
   if(!key(q.domain)||!domainByKey.has(q.domain)||typeof q.includeChildren!=="boolean"||!bound||q.cursor!==null&&typeof q.cursor!=="string")return no();
   for(const [id,c] of cursors)if(c.expires<=a.t)cursors.delete(id);
   const signature=JSON.stringify([a.app,a.generation,q.domain,q.includeChildren,q.limit,q.maxContextBytes]);
   let offset=0;
   if(q.cursor!==null){const c=cursors.get(q.cursor);if(!c||c.signature!==signature||c.session!==session||c.expires<=a.t)return no();offset=c.offset;cursors.delete(q.cursor);}
   const ds=[q.domain];if(q.includeChildren)for(let i=0;i<ds.length;i++)ds.push(...(children.get(ds[i])??[]));
   const candidates=ds.flatMap(d=>byDomain.get(a.app+":"+d)??[]).sort((x,y)=>x.canonicalKey.localeCompare(y.canonicalKey));
   const result=[];let i=offset,scanned=0;
   while(i<candidates.length&&result.length<q.limit&&scanned++<100){const p=read(a,candidates[i++]);if(p&&!f.seen.get(p.revisionId)?.invalid)result.push(p);}
   // Do not disclose a cursor merely because hidden or ineligible records remain.
   let next=null,j=i,checked=0;while(j<candidates.length&&checked++<100){const p=read(a,candidates[j++]);if(p&&!f.seen.get(p.revisionId)?.invalid){if(cursors.size>=1000)return no();next="cursor-"+(++cursorSeq);break;}}
   const output=finish(a,op,{state:"ok",items:result,cursor:next,synthetic:true,publishable:false},result,q.maxContextBytes);
   if(output.state==="ok"&&next)cursors.set(next,{signature,session,offset:i,expires:a.t+60000});return output;
  }
  if(op==="revocations"){
   if(!bound||!Number.isSafeInteger(q.after)||q.after<0||q.after>f.delivered||q.after<f.ack)return no();
   const events=f.events.slice(q.after,q.after+q.limit),end=q.after+events.length,complete=end===f.events.length;
   const result=finish(a,op,{state:"ok",events,through:end,checkpoint:complete?{through:end,checkedAt:a.t,validUntil:Math.min(a.t+60000,a.sessionUntil),generation:a.generation,synthetic:true}:null,synthetic:true,publishable:false},[],q.maxContextBytes);
   if(result.state==="ok")f.delivered=Math.max(f.delivered,end);return result;
  }
  if(op==="ack"){
   if(!Number.isSafeInteger(q.sequence)||q.sequence<f.ack||q.sequence>f.delivered)return no();
   const result=finish(a,op,{state:"ok",acknowledged:q.sequence,synthetic:true,publishable:false},[],q.maxContextBytes);
   if(result.state==="ok")f.ack=q.sequence;return result;
  }return no();
 }
 return Object.freeze({call});
}
