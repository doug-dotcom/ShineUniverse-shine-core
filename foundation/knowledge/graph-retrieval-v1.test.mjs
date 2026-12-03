import {test} from 'node:test';
import {createKnowledgeGraph} from './graph-retrieval-v1.mjs';
import {createGreenKnowledgeAdapter} from './green-reuse-v1.mjs';
import {createAcquisitionEngine} from './acquisition-v1.mjs';
import {createVerificationEngine,canonicalDigest} from './verification-v1.mjs';
function runGraphCases(make,build){
 const names=[];function eq(a,b){if(a!==b)throw Error("expected "+b+" got "+a)}function test(n,fn){fn();names.push(n)}
 const S=()=>build(make);
 test("exact get uses verified pin",()=>{let s=S();eq(s.call("get",s.get).state,"ok")});
 test("wrong revision unavailable",()=>{let s=S();eq(s.call("get",{...s.get,revisionId:"f".repeat(64)}).state,"unavailable")});
 test("unknown session unavailable",()=>{let s=S();eq(s.g.call("missing","get",{...s.base,...s.get}).state,"unavailable")});
 test("private input rejected",()=>{let s=S();eq(s.call("get",{...s.get,scope:"private"}).state,"unavailable")});
 test("unexpected private field rejected",()=>{let s=S();eq(s.call("get",{...s.get,history:"private"}).state,"unavailable")});
 test("wrong policy generation",()=>{let s=S();eq(s.call("get",{...s.get,policyGeneration:2}).state,"unavailable")});
 test("wrong locale",()=>{let s=S();eq(s.call("get",{...s.get,context:{...s.base.context,locale:"en-US"}}).state,"unavailable")});
 test("no paid fallback",()=>{let s=S();eq(s.call("get",{...s.get,modelBudget:1}).state,"unavailable")});
 test("app isolation",()=>{let s=S();eq(s.g.call("other","get",{...s.base,...s.get}).state,"unavailable")});
 test("capability not granted",()=>{let s=S();eq(s.g.call("limited","get",{...s.base,...s.get}).state,"unavailable")});
 test("discovery metadata not grant",()=>{let s=S();eq(s.g.call("limited","discover",s.base).operations.join(","),"discover")});
 test("domain indexed search",()=>{let s=S();eq(s.call("search",s.search).items.length,2)});
 test("domain hierarchy search",()=>{let s=S();eq(s.call("search",{...s.search,domain:"root",includeChildren:true}).items.length,2)});
 test("pagination",()=>{let s=S(),a=s.call("search",{...s.search,limit:1});eq(a.items.length,1);let b=s.call("search",{...s.search,limit:1,cursor:a.cursor});eq(b.items.length,1);eq(b.items[0].revisionId===a.items[0].revisionId,false);eq(b.cursor,null)});
 test("cursor scoped to query",()=>{let s=S(),a=s.call("search",{...s.search,limit:1});eq(s.call("search",{...s.search,limit:2,cursor:a.cursor}).state,"unavailable")});
 test("bounded context",()=>{let s=S();eq(s.call("get",{...s.get,maxContextBytes:1}).state,"unavailable")});
 test("typed association non-evidence",()=>{let s=S();let r=s.call("traverse",{...s.get,depth:3,limit:20});eq(r.edges.length,1);eq(r.edges[0].factualProof,false);eq(r.edges[0].kind,"editorial-association")});
 test("withdrawn edge review hidden",()=>{let s=S();s.withdrawEdge();eq(s.call("traverse",{...s.get,depth:2,limit:20}).edges.length,0)});
 test("edge review revision mismatch hidden",()=>{let s=S();s.tamperEdge();eq(s.call("traverse",{...s.get,depth:2,limit:20}).edges.length,0)});
 test("cycle traversal bounded",()=>{let s=S();eq(s.call("traverse",{...s.get,depth:3,limit:20}).edges.length,1)});
 test("depth bound",()=>{let s=S();eq(s.call("traverse",{...s.get,depth:4,limit:20}).state,"unavailable")});
 test("revoked target hidden",()=>{let s=S();s.withdrawOther();eq(s.call("traverse",{...s.get,depth:2,limit:20}).edges.length,0)});
 test("withdrawal invalidates retrieved revision",()=>{let s=S();s.call("get",s.get);s.withdraw();eq(s.call("get",s.get).state,"unavailable");let r=s.call("revocations",{after:0,limit:20});eq(r.events.length,1);eq(r.events[0].revisionId,s.get.revisionId)});
 test("no hidden revocation leakage",()=>{let s=S();s.withdraw();eq(s.call("revocations",{after:0,limit:20}).events.length,0)});
 test("ack only delivered sequence",()=>{let s=S();s.call("get",s.get);s.withdraw();eq(s.call("ack",{sequence:1}).state,"unavailable");s.call("revocations",{after:0,limit:20});eq(s.call("ack",{sequence:1}).acknowledged,1);eq(s.call("ack",{sequence:0}).state,"unavailable")});
 test("ack does not issue checkpoint",()=>{let s=S();eq(s.call("ack",{sequence:0}).checkpoint,undefined)});
 test("audit failure denies",()=>{let s=S();s.breakAudit();eq(s.call("get",s.get).state,"unavailable")});
 test("session expiry",()=>{let s=S();s.expire();eq(s.call("get",s.get).state,"unavailable")});
 test("feed bounded",()=>{let s=S();eq(s.call("revocations",{after:0,limit:21}).state,"unavailable")});
 test("domain cycle rejected",()=>{let s=S();let err;try{s.badDomain()}catch(e){err=e.message}eq(err,"domain-cycle-or-depth")});
 return names;
}
function graphFixture(make,build,makeGreen){
 let t=100000,fail=false;const context={locale:"en-AU",jurisdiction:"global",units:"metric",audience:"public",profile:"general"};
 const b=build(()=>t),policies=new Map(["doom","shine-ai"].map(app=>[app,{synthetic:true,active:true,publicReuse:true,generation:1}]));
 const pins=new Map([b.first,b.second].map(r=>["doom:"+r.canonicalKey,{...r,context,app:"doom",synthetic:true,policyGeneration:1,validUntil:t+1000}]));
 const green=makeGreen({verification:b.verification,policies,pins,clock:()=>t});
 const capabilities=["discover","search","get","traverse","revocations","ack"];
 const sessions=new Map([["ok",{app:"doom",synthetic:true,active:true,policyGeneration:1,validUntil:t+2000,capabilities}],["other",{app:"shine-ai",synthetic:true,active:true,policyGeneration:1,validUntil:t+2000,capabilities}],["limited",{app:"doom",synthetic:true,active:true,policyGeneration:1,validUntil:t+2000,capabilities:["discover"]}]]);
 const nodes=[b.first,b.second].map(r=>({app:"doom",canonicalKey:r.canonicalKey,revisionId:r.revisionId,contentHash:r.contentHash,domain:"science"}));
 const domains=[{key:"root",parent:null},{key:"science",parent:"root"}];
 const edges=[[b.first,b.second],[b.second,b.first]].map(([a,b])=>({app:"doom",from:a.canonicalKey,to:b.canonicalKey,fromRevision:a.revisionId,toRevision:b.revisionId,type:"related",reviewer:"fixture-reviewer",reviewReceipt:a.revisionId,validUntil:t+500,synthetic:true}));
 const edgeReviews=new Map(edges.map(e=>[e.reviewReceipt,{...e,active:true,disposition:'approved'}]));
 const deps={green,policies,sessions,nodes,domains,edges,edgeReviews,clock:()=>t,audit:()=>!fail},g=make(deps);
 const base={scope:"public",synthetic:true,modelBudget:0,embeddingBudget:0,context,maxContextBytes:16384,policyGeneration:1};
 const get={canonicalKey:b.first.canonicalKey,revisionId:b.first.revisionId,contentHash:b.first.contentHash};
 return {g,base,get,search:{domain:"science",includeChildren:false,limit:20,cursor:null},call:(op,q)=>g.call("ok",op,{...base,...q}),withdraw:b.withdraw,withdrawOther:b.withdrawOther,expire:()=>t+=2001,breakAudit:()=>{fail=true},withdrawEdge:()=>{edgeReviews.get(edges[0].reviewReceipt).active=false},tamperEdge:()=>{edgeReviews.get(edges[0].reviewReceipt).toRevision='f'.repeat(64)},badDomain:()=>make({...deps,domains:[{key:"root",parent:"science"},{key:"science",parent:"root"}]})};
}
function nativeBuild(createAcquisitionEngine,createVerificationEngine,canonicalDigest,clock){
 const rights=new Map(),fixtures=new Map(),evidence=new Map(),reviewers=new Map([["reviewer-one",{synthetic:true,role:"ske_review",active:true}]]);
 const makeRights=(id,uri)=>({synthetic:true,assetUri:uri,disposition:"approved",withdrawn:false,territory:"global",reliability:"primary",licenceClass:"cc0",commercial:true,acquisition:true,adaptation:true,redistribution:true,thirdPartyCleared:true,attributionChecked:true,attribution:"Fixture "+id,proofHash:"a".repeat(64),validUntil:clock()+50000,reviewUntil:clock()+50000});
 for(let i=1;i<=2;i++){let uri="https://example.invalid/source-"+i,other="https://example.invalid/support-"+i;rights.set("rights-"+i,makeRights("rights-"+i,uri));rights.set("support-"+i,makeRights("support-"+i,other));fixtures.set(uri,{synthetic:true,extracted:["Fictional source note"],understanding:"Fictional understanding",draft:{summary:"Synthetic shared concept "+i,claims:[{proposition:"Fictional claim "+i,locator:"fixture:1",uncertainty:"Fixture only"}]}});}
 const a=createAcquisitionEngine({rights,fixtures,clock});
 const v=createVerificationEngine({readStaged:id=>{let j=a.getJob(id);return j?{jobState:j.state,author:"ske-synthetic-ingest",candidate:a.getCandidate(j.candidateKey)}:null},rights,evidence,reviewers,clock});
 const pins=[];
 for(let i=1;i<=2;i++){const uri="https://example.invalid/source-"+i,j=a.run(a.submit({assetUri:uri,conceptKey:"concept-"+i,dataClass:"synthetic-public",domain:"science",idempotencyKey:"job-"+i,locale:"en-AU",paidBudget:0,rightsId:"rights-"+i}).id);if(j.state!=="staged")throw Error("not staged");const r=v.register(j.id);const rows=["rights-"+i,"support-"+i].map((id,n)=>{let a=rights.get(id);const b={id:"ev-"+i+"-"+n,contentHash:r.contentHash,claimIndex:0,proposition:r.candidate.claims[0].proposition,sourceUri:a.assetUri,rightsId:id,proofHash:a.proofHash,attribution:a.attribution,locator:n===0?"fixture:1":"fixture:2",originGroup:"origin-"+n,stance:"support",observedAt:clock()-1,validUntil:clock()+10000,synthetic:true};return {...b,integrityHash:canonicalDigest(JSON.stringify(b))}});evidence.set(r.contentHash,rows);const receipt=v.review(r.id,"reviewer-one",{decision:"approve",reason:"Synthetic independent review",summarySupported:true,atomicClaims:true});if(receipt.decision!=="synthetic-approved")throw Error(receipt.reasonCode);pins.push({canonicalKey:r.candidate.canonicalKey,revisionId:r.id,contentHash:r.contentHash,evidenceHash:receipt.evidenceHash});}
 return {verification:v,first:pins[0],second:pins[1],withdraw:()=>{rights.get("rights-1").withdrawn=true},withdrawOther:()=>{rights.get("rights-2").withdrawn=true}};
}
test('SKE graph retrieval integrated acceptance',()=>{const cases=runGraphCases(createKnowledgeGraph,m=>graphFixture(m,c=>nativeBuild(createAcquisitionEngine,createVerificationEngine,canonicalDigest,c),createGreenKnowledgeAdapter));if(cases.length!==30)throw Error('unexpected case count');console.log(cases.join('\n'));});
