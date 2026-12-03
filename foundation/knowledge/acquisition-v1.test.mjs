import {test} from 'node:test';
import {createAcquisitionEngine} from './acquisition-v1.mjs';
function runAcquisitionTests(createEngine){
 let t=1000;const asset="https://example.invalid/fiction",id="rights-one";
 const rights=new Map([[id,{synthetic:true,assetUri:asset,disposition:"approved",withdrawn:false,territory:"global",reliability:"primary",licenceClass:"cc0",commercial:true,acquisition:true,adaptation:true,redistribution:true,thirdPartyCleared:true,attributionChecked:true,attribution:"Synthetic credit",proofHash:"a".repeat(64),validUntil:2000,reviewUntil:2000}]]);
 const fixture={synthetic:true,extracted:["Fictional source note."],understanding:"An invented concept for testing.",draft:{summary:"Synthetic educational explanation.",claims:[{proposition:"An invented assertion.",locator:"fixture:1",uncertainty:"Not real knowledge."}]}};
 const fixtures=new Map([[asset,fixture]]);
 const E=()=>createEngine({rights,fixtures,clock:()=>t});
 const req=(over={})=>({assetUri:asset,conceptKey:"fixture",dataClass:"synthetic-public",domain:"science",idempotencyKey:"job-one",locale:"en-AU",paidBudget:0,rightsId:id,...over});
 let passed=[];function test(name,fn){fn();passed.push(name)}function eq(a,b){if(a!==b)throw Error("expected "+b+" got "+a)}function throws(fn,msg){let observed;try{fn()}catch(e){observed=e.message}eq(observed,msg)}
 test("staging never verifies or publishes",()=>{let e=E(),j=e.run(e.submit(req()).id),c=e.getCandidate(j.candidateKey);eq(j.state,"staged");eq(c.state,"proposed");eq(c.verified,false);eq(c.publishable,false);eq(c.claims[0].rightsId,id);eq(c.attribution,"Synthetic credit")});
 test("same request replay",()=>{let e=E(),j=e.submit(req());e.run(j.id);eq(e.submit(req()).state,"staged");eq(e.counts().jobs,1)});
 test("changed payload conflict",()=>{let e=E();e.submit(req());throws(()=>e.submit(req({conceptKey:"other"})),"idempotency-conflict")});
 test("content duplicate across jobs",()=>{let e=E();e.run(e.submit(req()).id);eq(e.run(e.submit(req({idempotencyKey:"job-two"})).id).state,"duplicate");eq(e.counts().candidates,1)});
 test("cross-concept exact duplicate",()=>{let e=E();e.run(e.submit(req()).id);eq(e.run(e.submit(req({idempotencyKey:"job-two",conceptKey:"other"})).id).state,"duplicate")});
 test("duplicate with changed rights proof quarantined",()=>{let e=E();e.run(e.submit(req()).id);let a=rights.get(id);a.proofHash="b".repeat(64);eq(e.run(e.submit(req({idempotencyKey:"job-two"})).id).reason,"duplicate-provenance-conflict");a.proofHash="a".repeat(64)});
 test("changed concept requires revision",()=>{let e=E();e.run(e.submit(req()).id);let old=fixture.draft.summary;fixture.draft.summary="Changed synthetic explanation";eq(e.run(e.submit(req({idempotencyKey:"job-two"})).id).reason,"concept-revision-required");fixture.draft.summary=old});
 test("unknown rights quarantined",()=>{let e=E();eq(e.submit(req({rightsId:"missing"})).state,"quarantined")});
 test("withdrawal after queue",()=>{let e=E(),j=e.submit(req());rights.get(id).withdrawn=true;eq(e.run(j.id).state,"quarantined");rights.get(id).withdrawn=false});
 test("expired review quarantined",()=>{let e=E();t=2000;eq(e.submit(req()).state,"quarantined");t=1000});
 test("noncommercial rights quarantined",()=>{let e=E();rights.get(id).licenceClass="cc-by-nc";eq(e.submit(req()).state,"quarantined");rights.get(id).licenceClass="cc0"});
 test("no paid budget",()=>throws(()=>E().submit(req({paidBudget:1})),"invalid-request"));
 test("no live URL",()=>throws(()=>E().submit(req({assetUri:"https://example.com/live"})),"invalid-request"));
 test("private input rejected",()=>throws(()=>E().submit(req({dataClass:"private"})),"invalid-request"));
 test("unexpected personal field rejected",()=>throws(()=>E().submit({...req(),user:"synthetic-user"}),"invalid-request"));
 test("batch bound before submission",()=>{let e=E();throws(()=>e.batch(Array.from({length:21},()=>req())),"batch-limit");eq(e.counts().jobs,0)});
 test("batch shape before submission",()=>{let e=E();throws(()=>e.batch([req(),req({paidBudget:1})]),"invalid-request");eq(e.counts().jobs,0)});
 test("retry then success",()=>{let e=E();fixture.transientFailures=1;let j=e.submit(req());eq(e.run(j.id).state,"retry");eq(e.run(j.id).state,"staged");fixture.transientFailures=0});
 test("retry exhausted and terminal",()=>{let e=E();fixture.transientFailures=3;let j=e.submit(req());e.run(j.id);e.run(j.id);eq(e.run(j.id).reason,"retry-exhausted");eq(e.run(j.id).attempts,3);fixture.transientFailures=0});
 test("interruption and bounded recovery",()=>{let e=E(),j=e.submit(req());eq(e.run(j.id,{interrupt:true}).state,"processing");eq(e.recover(j.id).state,"retry");eq(e.run(j.id).state,"staged")});
 test("verbatim fixture quarantined",()=>{let e=E(),old=fixture.draft.summary;fixture.draft.summary=fixture.extracted[0];eq(e.run(e.submit(req()).id).reason,"verbatim-fixture-match");fixture.draft.summary=old});
 test("bad output quarantined",()=>{let e=E(),old=fixture.draft.claims;fixture.draft.claims=[];eq(e.run(e.submit(req()).id).reason,"invalid-stage-output");fixture.draft.claims=old});
 test("duplicate claim quarantined",()=>{let e=E(),old=fixture.draft.claims;fixture.draft.claims=[old[0],old[0]];eq(e.run(e.submit(req()).id).reason,"duplicate-claim");fixture.draft.claims=old});
 test("snapshot mutation does not change store",()=>{let e=E(),j=e.run(e.submit(req()).id);let c=e.getCandidate(j.candidateKey);c.verified=true;eq(e.getCandidate(j.candidateKey).verified,false)});
 test("zero provider calls and cost",()=>{let e=E();e.run(e.submit(req()).id);eq(e.counts().paidCost,0);eq(e.counts().providerCalls,0)});
 return passed;
}
test('SKE acquisition synthetic acceptance',()=>{const passed=runAcquisitionTests(createAcquisitionEngine);if(passed.length!==25)throw Error('unexpected case count');console.log(passed.join('\n'));});
