import {test} from 'node:test';
import {createGreenKnowledgeAdapter} from './green-reuse-v1.mjs';
import {createAcquisitionEngine} from './acquisition-v1.mjs';
import {createVerificationEngine,canonicalDigest} from './verification-v1.mjs';
function runGreenCases(make,fixture){
 const names=[];const eq=(a,b)=>{if(a!==b)throw Error("expected "+b+" got "+a)};function test(n,fn){fn();names.push(n)}
 const S=()=>fixture(make);
 test("exact reviewed reuse",()=>{let s=S(),r=s.g.reuse("doom",s.q);eq(r.state,"synthetic-hit");eq(r.publishable,false);eq(r.providerCalls,0);eq(r.payload.contentHash,s.q.contentHash)});
 test("private bypass",()=>{let s=S();eq(s.g.reuse("doom",{...s.q,scope:"private"}).state,"denied")});
 test("unexpected context rejected",()=>{let s=S();eq(s.g.reuse("doom",{...s.q,history:"private"}).state,"denied")});
 test("wrong locale",()=>{let s=S();eq(s.g.reuse("doom",{...s.q,context:{...s.q.context,locale:"en-US"}}).state,"denied")});
 test("wrong units",()=>{let s=S();eq(s.g.reuse("doom",{...s.q,context:{...s.q.context,units:"imperial"}}).state,"denied")});
 test("wrong profile",()=>{let s=S();eq(s.g.reuse("doom",{...s.q,context:{...s.q.context,profile:"clinical"}}).state,"denied")});
 test("wrong jurisdiction",()=>{let s=S();eq(s.g.reuse("doom",{...s.q,context:{...s.q.context,jurisdiction:"au"}}).state,"denied")});
 test("unregistered app",()=>{let s=S();eq(s.g.reuse("unknown",s.q).state,"denied")});
 test("app isolation",()=>{let s=S();eq(s.g.reuse("shine-ai",s.q).state,"miss")});
 test("separately authorised cross-app reuse",()=>{let s=S();s.authoriseOther();eq(s.g.reuse("shine-ai",s.q).state,"synthetic-hit")});
 test("pin generation mismatch",()=>{let s=S();s.pin().policyGeneration=2;eq(s.g.reuse("doom",s.q).state,"miss")});
 test("pin canonical key mismatch",()=>{let s=S();s.pin().canonicalKey="science:other:en-AU:global:general";eq(s.g.reuse("doom",s.q).state,"miss")});
 test("verification dependency failure",()=>{let s=S();s.breakVerification();eq(s.g.reuse("doom",s.q).state,"miss")});
 test("policy drift",()=>{let s=S();eq(s.g.reuse("doom",{...s.q,policyGeneration:2}).state,"denied")});
 test("no paid fallback",()=>{let s=S();eq(s.g.reuse("doom",{...s.q,modelBudget:1}).state,"denied");eq(s.g.metrics().modelCalls,0)});
 test("no embeddings",()=>{let s=S();eq(s.g.reuse("doom",{...s.q,embeddingBudget:1}).state,"denied")});
 test("changed revision miss",()=>{let s=S();eq(s.g.reuse("doom",{...s.q,revisionId:"f".repeat(64)}).state,"miss")});
 test("changed hash miss",()=>{let s=S();eq(s.g.reuse("doom",{...s.q,contentHash:"f".repeat(64)}).state,"miss")});
 test("context envelope bound",()=>{let s=S();eq(s.g.reuse("doom",{...s.q,maxContextBytes:1}).state,"miss")});
 test("withdrawal rechecked",()=>{let s=S();eq(s.g.reuse("doom",s.q).state,"synthetic-hit");s.withdraw();eq(s.g.reuse("doom",s.q).state,"miss")});
 test("expiry rechecked",()=>{let s=S();s.expire();eq(s.g.reuse("doom",s.q).state,"miss")});
 test("pin evidence mismatch",()=>{let s=S();s.pin().evidenceHash="f".repeat(64);eq(s.g.reuse("doom",s.q).state,"miss")});
 test("response mutation isolated",()=>{let s=S();let x=s.g.reuse("doom",s.q);x.payload.summary="tampered";eq(s.g.reuse("doom",s.q).payload.summary=== "tampered",false)});
 test("association is suggestion only",()=>{let s=S();const {revisionId,contentHash,...q}=s.q;let r=s.g.suggestions("doom",q);eq(r.state,"suggestions");eq(r.items.length,1);eq(r.items[0].factualProof,false);eq(r.items[0].publishable,false)});
 test("suggestion cannot substitute for exact pin",()=>{let s=S();const {revisionId,contentHash,...q}=s.q;let x=s.g.suggestions("doom",q).items[0];eq(s.g.reuse("doom",{...s.q,canonicalKey:x.canonicalKey}).state,"miss")});
 test("private suggestions denied",()=>{let s=S();const {revisionId,contentHash,...q}=s.q;eq(s.g.suggestions("doom",{...q,scope:"private"}).state,"denied")});
 test("revoked suggestion excluded",()=>{let s=S();s.withdrawOther();const {revisionId,contentHash,...q}=s.q;eq(s.g.suggestions("doom",q).items.length,0)});
 test("zero observed external work",()=>{let s=S();s.g.reuse("doom",s.q);let m=s.g.metrics();eq(m.modelCalls,0);eq(m.embeddingCalls,0);eq(m.paidCost,0)});
 return names;
}
function testFixture(make,build){
 let t=100000;const context={locale:"en-AU",jurisdiction:"global",units:"metric",audience:"public",profile:"general"};
 const {verification,first,second,withdraw,withdrawOther}=build(()=>t);
 const policies=new Map(["doom","shine-ai"].map(app=>[app,{synthetic:true,active:true,publicReuse:true,generation:1}]));
 const pins=new Map([first,second].map(r=>["doom:"+r.canonicalKey,{...r,context,app:"doom",synthetic:true,policyGeneration:1,validUntil:t+1000}]));
 let unavailable=false;const guarded={getRevision:id=>{if(unavailable)throw Error('offline');return verification.getRevision(id)},status:id=>verification.status(id)};
 const g=make({verification:guarded,policies,pins,clock:()=>t});
 const q={scope:"public",synthetic:true,modelBudget:0,embeddingBudget:0,context,maxContextBytes:16384,policyGeneration:1,canonicalKey:first.canonicalKey,revisionId:first.revisionId,contentHash:first.contentHash};
 return {g,q,pin:()=>pins.get("doom:"+first.canonicalKey),withdraw,withdrawOther,expire:()=>t+=1001,authoriseOther:()=>pins.set("shine-ai:"+first.canonicalKey,{...pins.get("doom:"+first.canonicalKey),app:"shine-ai"}),breakVerification:()=>{unavailable=true}};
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
test('SKE Green integrated synthetic acceptance',()=>{const cases=runGreenCases(createGreenKnowledgeAdapter,m=>testFixture(m,c=>nativeBuild(createAcquisitionEngine,createVerificationEngine,canonicalDigest,c)));if(cases.length!==28)throw Error('unexpected case count');console.log(cases.join('\n'));});
