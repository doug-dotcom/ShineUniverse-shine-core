import {test} from 'node:test';
import {createVerificationEngine,canonicalDigest} from './verification-v1.mjs';
import {createAcquisitionEngine} from './acquisition-v1.mjs';
function runVerificationCases(make,stageFactory,digest){
 const names=[];const assert=(x,m)=>{if(!x)throw Error(m)},eq=(a,b)=>assert(a===b,`expected ${b}; got ${a}`),denied=(fn,m)=>{let e;try{fn()}catch(x){e=x.message}eq(e,m)};
 const test=(n,fn)=>{fn();names.push(n)};
 function setup(){
  let t=100000000;
  const asset="https://example.invalid/a",asset2="https://example.invalid/b";
  const rights=new Map();
  for(const [id,url] of [["rights-a",asset],["rights-b",asset2]])rights.set(id,{synthetic:true,assetUri:url,disposition:"approved",withdrawn:false,territory:"global",reliability:"primary",licenceClass:"cc0",commercial:true,acquisition:true,adaptation:true,redistribution:true,thirdPartyCleared:true,attributionChecked:true,attribution:"Fixture "+id,proofHash:"a".repeat(64),validUntil:t+50000,reviewUntil:t+50000});
  const fixture={synthetic:true,extracted:["Synthetic source note"],understanding:"Fictional understanding",draft:{summary:"Fictional explanation",claims:[{proposition:"Fictional atomic assertion",locator:"fixture:1",uncertainty:"Fictional only"}]}};
  const req={assetUri:asset,conceptKey:"fixture",dataClass:"synthetic-public",domain:"science",idempotencyKey:"job-one",locale:"en-AU",paidBudget:0,rightsId:"rights-a"};
  const staged=stageFactory({rights,fixture,req,clock:()=>t}),readStaged=id=>staged.read(id);
  const evidence=new Map(),reviewers=new Map([["reviewer-one",{synthetic:true,role:"ske_review",active:true}],["ske-synthetic-ingest",{synthetic:true,role:"ske_review",active:true}]]);
  const e=make({readStaged,rights,evidence,reviewers,clock:()=>t,digest});
  const r=e.register(staged.id);
  const makeEvidence=(over={})=>{
   const b={id:"evidence-a",contentHash:r.contentHash,claimIndex:0,proposition:r.candidate.claims[0].proposition,sourceUri:asset,rightsId:"rights-a",proofHash:"a".repeat(64),attribution:"Fixture rights-a",locator:"fixture:1",originGroup:"origin-a",stance:"support",observedAt:t-100,validUntil:t+10000,synthetic:true,...over};return {...b,integrityHash:digest(JSON.stringify(b))};
  };
  const a=makeEvidence(),b=makeEvidence({id:"evidence-b",sourceUri:asset2,rightsId:"rights-b",attribution:"Fixture rights-b",originGroup:"origin-b",locator:"fixture:2"});
  evidence.set(r.contentHash,[a,b]);
  const approve=(over={})=>e.review(r.id,"reviewer-one",{decision:"approve",reason:"Independent synthetic review",summarySupported:true,atomicClaims:true,...over});
  return {e,r,a,b,evidence,rights,reviewers,approve,makeEvidence,staged,fixture,req,setTime:x=>t=x,t};
 }
 test("acquisition to independent review",()=>{let s=setup();eq(s.e.status(s.r.id).state,"proposed");eq(s.approve().decision,"synthetic-approved");eq(s.e.status(s.r.id).state,"synthetic-approved");eq(s.e.status(s.r.id).publishable,false)});
 test("self review denied",()=>{let s=setup();denied(()=>s.e.review(s.r.id,"ske-synthetic-ingest",{}),"reviewer-denied")});
 test("unknown reviewer denied",()=>{let s=setup();denied(()=>s.e.review(s.r.id,"unknown",{}),"reviewer-denied")});
 test("unsupported summary quarantined",()=>eq(setup().approve({summarySupported:false}).reasonCode,"summary-not-supported"));
 test("non atomic claims quarantined",()=>eq(setup().approve({atomicClaims:false}).reasonCode,"non-atomic-claims"));
 test("explicit rejection quarantined",()=>eq(setup().approve({decision:"reject"}).reasonCode,"reviewer-rejected"));
 test("missing evidence",()=>{let s=setup();s.evidence.clear();eq(s.approve().reasonCode,"evidence-missing-or-unbounded")});
 test("single source insufficient",()=>{let s=setup();s.evidence.set(s.r.contentHash,[s.a]);eq(s.approve().reasonCode,"insufficient-independent-corroboration")});
 test("same underlying origin insufficient",()=>{let s=setup();s.evidence.set(s.r.contentHash,[s.a,s.makeEvidence({id:"evidence-b",sourceUri:s.b.sourceUri,rightsId:s.b.rightsId,attribution:s.b.attribution,originGroup:"origin-a"})]);eq(s.approve().reasonCode,"insufficient-independent-corroboration")});
 test("same source not independent",()=>{let s=setup();s.evidence.set(s.r.contentHash,[s.a,s.makeEvidence({id:"evidence-b",originGroup:"origin-b"})]);eq(s.approve().reasonCode,"insufficient-independent-corroboration")});
 test("contradiction blocks",()=>{let s=setup();s.evidence.set(s.r.contentHash,[s.a,s.makeEvidence({id:"evidence-c",stance:"contradict"})]);eq(s.approve().reasonCode,"contradiction")});
 test("unresolved uncertainty blocks",()=>{let s=setup();s.evidence.set(s.r.contentHash,[s.a,s.makeEvidence({id:"evidence-c",stance:"uncertain"})]);eq(s.approve().reasonCode,"uncertainty-unresolved")});
 test("tampered evidence integrity",()=>{let s=setup();s.b.locator="tampered";eq(s.approve().reasonCode,"evidence-integrity")});
 test("wrong claim binding",()=>{let s=setup();s.evidence.set(s.r.contentHash,[s.makeEvidence({proposition:"Different claim"}),s.b]);eq(s.approve().reasonCode,"evidence-invalid-or-stale")});
 test("wrong original locator",()=>{let s=setup();s.evidence.set(s.r.contentHash,[s.makeEvidence({locator:"wrong"}),s.b]);eq(s.approve().reasonCode,"original-evidence-unbound")});
 test("expired evidence",()=>{let s=setup();s.setTime(s.t+10000);eq(s.approve().reasonCode,"evidence-invalid-or-stale")});
 test("rights withdrawal before review",()=>{let s=setup();s.rights.get("rights-b").withdrawn=true;eq(s.approve().reasonCode,"evidence-rights-ineligible")});
 test("rights withdrawal after review",()=>{let s=setup();s.approve();s.rights.get("rights-b").withdrawn=true;eq(s.e.status(s.r.id).state,"quarantined")});
 test("review expires",()=>{let s=setup();s.approve();s.setTime(s.t+10000);eq(s.e.status(s.r.id).state,"quarantined")});
 test("revoked reviewer",()=>{let s=setup();s.approve();s.reviewers.get("reviewer-one").active=false;eq(s.e.status(s.r.id).reason,"reviewer-revoked")});
 test("changed evidence requires re-review",()=>{let s=setup();s.approve();s.evidence.set(s.r.contentHash,[s.a,s.b,s.makeEvidence({id:"evidence-c"})]);eq(s.e.status(s.r.id).state,"quarantined")});
 test("observed withdrawal cannot resurrect approval",()=>{let s=setup();s.approve();s.rights.get("rights-b").withdrawn=true;eq(s.e.status(s.r.id).state,"quarantined");s.rights.get("rights-b").withdrawn=false;eq(s.e.status(s.r.id).state,"quarantined")});
 test("clock rollback invalidates approval",()=>{let s=setup();s.approve();s.setTime(s.t-1);eq(s.e.status(s.r.id).reason,"clock-rollback")});
 test("review receipt immutable",()=>{let s=setup();let r=s.approve();r.decision="tampered";eq(s.e.getReceipt(s.r.id).decision,"synthetic-approved");denied(()=>s.approve(),"immutable-review")});
 test("duplicate revision idempotent",()=>{let s=setup();eq(s.e.register(s.staged.id).id,s.r.id)});
 test("revision requires exact predecessor and supersedes",()=>{let s=setup();s.approve();s.staged.revise();denied(()=>s.e.register(s.staged.id),"revision-conflict");let n=s.e.register(s.staged.id,{previous:s.r.id});eq(n.revision,2);eq(s.e.status(s.r.id).state,"superseded");eq(s.e.status(n.id).state,"proposed")});
 test("nonstaged source denied",()=>{let s=setup();denied(()=>s.e.register("missing"),"not-staged")});
 test("unknown revision unavailable",()=>eq(setup().e.status("missing").state,"unavailable"));
 return names;
}
function actualStageFactory(createAcquisitionEngine,{rights,fixture,req,clock}){
 let engine,id;
 function stage(){engine=createAcquisitionEngine({rights,fixtures:new Map([[req.assetUri,fixture]]),clock});id=engine.submit(req).id;const j=engine.run(id);if(j.state!=="staged")throw Error("fixture failed to stage")}
 stage();
 return {get id(){return id},read(key){const j=engine.getJob(key);return j?{jobState:j.state,author:"ske-synthetic-ingest",candidate:engine.getCandidate(j.candidateKey)}:null},revise(){fixture.draft.summary="Revised fictional explanation";stage()}};
}
test('SKE verification integrated synthetic acceptance',()=>{if(canonicalDigest('abc')!=='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')throw Error('SHA256 mismatch');const cases=runVerificationCases(createVerificationEngine,d=>actualStageFactory(createAcquisitionEngine,d),canonicalDigest);if(cases.length!==28)throw Error('unexpected case count');console.log(cases.join('\n'));});
