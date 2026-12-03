import {test} from 'node:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import {sealSyntheticTransfer,verifySyntheticTransfer} from './transfer-integrity-v1.mjs';
import {validCard,validateDeck} from './fixtures/doom-card-validator.pinned.mjs';
import {createDoomConsumer} from './doom-consumer-v1.mjs';
import {createKnowledgeGraph} from './graph-retrieval-v1.mjs';
import {createGreenKnowledgeAdapter} from './green-reuse-v1.mjs';
import {createAcquisitionEngine} from './acquisition-v1.mjs';
import {createVerificationEngine,canonicalDigest} from './verification-v1.mjs';
function runDoomCases(make,fixture,digest){
 const names=[];const eq=(a,b)=>{if(a!==b)throw Error("expected "+b+" got "+a)};const test=(n,fn)=>{fn();names.push(n)};
 const S=()=>fixture(make,digest);
 test("synthetic transfer remains nonpublishable",()=>{let s=S();eq(s.c.importOne(s.get).state,"staged");let x=s.c.preview()[0];eq(x.publishable,false);eq(x.card.type,"knowledge");eq(x.card.contentBasis,"original_summary");eq(x.card.quoteText,null);eq(x.revisionId,s.get.revisionId)});
 test("actual pinned Doom validator accepts projected synthetic card",()=>{let s=S();eq(s.c.importOne(s.get).state,"staged");const card=s.c.preview()[0].card;eq(validCard(card),true);eq(validateDeck([card]).length,1)});
 test("duplicate idempotent",()=>{let s=S();s.c.importOne(s.get);eq(s.c.importOne(s.get).state,"duplicate");eq(s.c.status().staged,1)});
 test("wrong revision held",()=>{let s=S();eq(s.c.importOne({...s.get,revisionId:"f".repeat(64)}).state,"held")});
 test("wrong hash held",()=>{let s=S();eq(s.c.importOne({...s.get,contentHash:"f".repeat(64)}).state,"held")});
 test("private field denied",()=>{let s=S();eq(s.c.importOne({...s.get,privateContext:"fixture"}).state,"held")});
 test("source attribution retained",()=>{let s=S();s.c.importOne(s.get);eq(s.c.preview()[0].card.sourceNote.includes(s.c.preview()[0].attribution),true)});
 test("immutable snapshot copy",()=>{let s=S();s.c.importOne(s.get);let p=s.c.preview()[0];p.card.body="changed";eq(s.c.preview()[0].card.body==="changed",false)});
 test("withdrawal after import",()=>{let s=S();s.c.importOne(s.get);s.withdraw();eq(s.c.sync().state,"synced");eq(s.c.preview().length,0)});
 test("withdrawal before import",()=>{let s=S();s.withdraw();eq(s.c.importOne(s.get).state,"held")});
 test("source dependency outage suppresses after failed poll",()=>{let s=S();s.c.importOne(s.get);s.offline();eq(s.c.sync().state,"held");eq(s.c.preview().length,0)});
 test("no import during outage",()=>{let s=S();s.offline();eq(s.c.importOne(s.get).state,"held")});
 test("individual content expiry",()=>{let s=S();s.c.importOne(s.get);s.advance(1001);eq(s.c.preview().length,0)});
 test("clock rollback denies",()=>{let s=S();s.c.importOne(s.get);s.advance(-1);eq(s.c.preview().length,0)});
 test("unrelated Doom cards survive",()=>{let s=S();s.c.importOne(s.get);s.offline();s.c.sync();eq(s.c.standalone()[0].id,"existing-doom-card")});
 test("batch bound",()=>{let s=S();eq(s.c.batch(Array.from({length:21},()=>s.get)).reason,"batch-limit");eq(s.c.status().staged,0)});
 test("batch duplicate",()=>{let s=S();let r=s.c.batch([s.get,s.get]);eq(r.results[0].state,"staged");eq(r.results[1].state,"duplicate")});
 test("forged publishable response held",()=>{let s=S();s.mutate(r=>({...r,item:{...r.item,publishable:true}}));eq(s.c.importOne(s.get).state,"held")});
 test("missing provenance held",()=>{let s=S();s.mutate(r=>({...r,item:{...r.item,evidenceHash:""}}));eq(s.c.importOne(s.get).state,"held")});
 test("live source URI held",()=>{let s=S();s.mutate(r=>({...r,item:{...r.item,claims:r.item.claims.map(c=>({...c,sourceUri:"https://example.com/live"}))}}));eq(s.c.importOne(s.get).state,"held")});
 test("malformed checkpoint held",()=>{let s=S();s.badCheckpoint();eq(s.c.importOne(s.get).state,"held")});
 test("ack unavailable held",()=>{let s=S();s.badAck();eq(s.c.importOne(s.get).state,"held")});
 test("revision snapshot digest bound",()=>{let s=S();s.c.importOne(s.get);let x=s.c.preview()[0],{snapshotHash,...body}=x;eq(snapshotHash,digest(JSON.stringify(body)))});
 test("existing id collision held",()=>{let s=S();let other=fixture(make,digest,true);eq(other.c.importOne(other.get).state,"held")});
 test("checkpoint expiry suppresses otherwise current content",()=>{let s=S();s.shortCheckpoint();eq(s.c.importOne(s.get).state,"staged");s.advance(11);eq(s.c.preview().length,0)});
 test("feed sequence gap rejected",()=>{let s=S();s.c.importOne(s.get);s.withdraw();s.gapFeed();eq(s.c.sync().state,"held");eq(s.c.preview().length,0)});
 test("source payload mutation held on duplicate",()=>{let s=S();s.c.importOne(s.get);s.mutate(r=>({...r,item:{...r.item,summary:"Changed synthetic summary"}}));eq(s.c.importOne(s.get).reason,"transfer-integrity")});
 test("withdrawal stays suppressed",()=>{let s=S();s.c.importOne(s.get);s.withdraw();s.c.sync();eq(s.c.preview().length,0);eq(s.c.importOne(s.get).state,"held")});
 return names;
}
function consumerFixture(make,digest,build,collision=false){
 let t=100000,off=false,mut=null,bc=false,ba=false,short=false,gap=false;
 const b=build(()=>t),get=b.get;
 const graphCall=(op,q)=>{if(off)throw Error("offline");if(op==="ack"&&ba)return {state:"unavailable"};const r=b.call(op,q);if(op==="get"&&mut&&r.item)return mut(r);if(op==="revocations"&&bc&&r.checkpoint)return {...r,checkpoint:{...r.checkpoint,generation:999}};if(op==="revocations"&&gap&&r.events?.length)return {...r,events:r.events.map(e=>({...e,sequence:e.sequence+1}))};if(op==="revocations"&&short&&r.checkpoint)return {...r,checkpoint:{...r.checkpoint,validUntil:t+10}};return r};
 const existingCards=[{id:collision?"ske-"+digest(get.canonicalKey):"existing-doom-card",type:"knowledge",body:"Unrelated fixture"}];
 const c=make({graphCall,clock:()=>t,transferTrust:b.transferTrust,existingCards});
 return {c,get,transferTrust:b.transferTrust,makeUntrustedConsumer:trust=>make({graphCall,clock:()=>t,transferTrust:trust,existingCards}),withdraw:b.withdraw,offline:()=>{off=true},advance:n=>t+=n,mutate:f=>{mut=f},badCheckpoint:()=>{bc=true},badAck:()=>{ba=true},shortCheckpoint:()=>{short=true},gapFeed:()=>{gap=true}};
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
function actualBuild(clock){
 const b=nativeBuild(createAcquisitionEngine,createVerificationEngine,canonicalDigest,clock),context={locale:"en-AU",jurisdiction:"global",units:"metric",audience:"public",profile:"general"};
 const policies=new Map([["doom",{synthetic:true,active:true,publicReuse:true,generation:1}]]);
 const pins=new Map([b.first,b.second].map(r=>["doom:"+r.canonicalKey,{...r,context,app:"doom",synthetic:true,policyGeneration:1,validUntil:clock()+1000}]));
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const transferTrust={keyId:'ske-fixture-1',publicKey};
 const green=createGreenKnowledgeAdapter({verification:b.verification,policies,pins,clock,transferIssuer:{keyId:transferTrust.keyId,privateKey}});
 const sessions=new Map([["doom-session",{app:"doom",synthetic:true,active:true,policyGeneration:1,validUntil:clock()+2000,capabilities:["get","revocations","ack"]}]]);
 const nodes=[b.first,b.second].map(r=>({app:"doom",canonicalKey:r.canonicalKey,revisionId:r.revisionId,contentHash:r.contentHash,domain:"science"}));
 const g=createKnowledgeGraph({green,policies,sessions,nodes,domains:[{key:"science",parent:null}],edges:[],edgeReviews:new Map(),clock,audit:()=>true});
 return {transferTrust,get:{canonicalKey:b.first.canonicalKey,revisionId:b.first.revisionId,contentHash:b.first.contentHash},withdraw:b.withdraw,call:(op,q)=>g.call("doom-session",op,q)};
}
test('SKE Doom consumer integrated synthetic acceptance',()=>{const cases=runDoomCases(createDoomConsumer,(m,d,c)=>consumerFixture(m,d,actualBuild,c),canonicalDigest);if(cases.length!==28)throw Error('unexpected case count');console.log(cases.join('\n'));});

test('GO 10 consolidated lifecycle: stage, validate, duplicate, revoke, preserve standalone',()=>{
 const s=consumerFixture(createDoomConsumer,canonicalDigest,actualBuild);
 const assert=(v,m)=>{if(!v)throw Error(m)};
 assert(s.c.importOne(s.get).state==='staged','exact reviewed transfer');
 const snapshot=s.c.preview()[0];
 assert(snapshot&&validCard(snapshot.card)&&snapshot.publishable===false,'isolated nonpublishable Doom shape');
 const {snapshotHash,...body}=snapshot;
 assert(snapshotHash===canonicalDigest(JSON.stringify(body)),'snapshot integrity');
 assert(s.c.importOne(s.get).state==='duplicate'&&s.c.status().staged===1,'idempotent transfer');
 assert(s.c.importOne({...s.get,privateContext:'synthetic'}).state==='held','private context rejected');
 s.withdraw();
 assert(s.c.sync().state==='synced'&&s.c.preview().length===0,'withdrawal propagated');
 assert(s.c.importOne(s.get).state==='held','withdrawn version cannot re-enter');
 s.offline();
 assert(s.c.sync().state==='held'&&s.c.preview().length===0,'dependency fails closed');
 assert(s.c.standalone()[0].id==='existing-doom-card','unrelated catalogue preserved');
 console.log('GO 10 lifecycle PASS: actual GO 05–09 modules, pinned Doom validator, synthetic dependencies only');
});

test('SKE-TGS-002 GO 01 adversarial signed first-import acceptance',()=>{
 const S=()=>consumerFixture(createDoomConsumer,canonicalDigest,actualBuild);
 const expect=(x,m)=>{if(!x)throw Error(m)};
 const attacks=[
 ['summary',p=>({...p,summary:'Altered summary before first import'})],
 ['claim',p=>({...p,claims:p.claims.map(c=>({...c,proposition:'Altered proposition'}))})],
 ['locator',p=>({...p,claims:p.claims.map(c=>({...c,locator:'fixture:forged'}))})],
 ['uncertainty',p=>({...p,claims:p.claims.map(c=>({...c,uncertainty:'Altered uncertainty'}))})],
 ['source',p=>({...p,claims:p.claims.map(c=>({...c,sourceUri:'https://example.invalid/forged'}))})],
 ['rights id',p=>({...p,claims:p.claims.map(c=>({...c,rightsId:'forged-rights'}))})],
 ['rights proof',p=>({...p,claims:p.claims.map(c=>({...c,proofHash:'e'.repeat(64)}))})],
 ['attribution',p=>({...p,attribution:'Altered credit'})],
 ['evidence digest',p=>({...p,evidenceHash:'e'.repeat(64)})],
 ['expiry',p=>({...p,validUntil:p.validUntil+10000})],
 ['signature',p=>({...p,integrity:{...p.integrity,signature:'0'.repeat(128)}})],
 ['app binding',p=>({...p,integrity:{...p.integrity,app:'shine-ai'}})],
 ['generation binding',p=>({...p,integrity:{...p.integrity,generation:2}})],
 ['key binding',p=>({...p,integrity:{...p.integrity,keyId:'other-key'}})],
 ['unsigned',p=>{const {integrity,...body}=p;return body}],
 ['unexpected field',p=>({...p,privateContext:'synthetic'})],
 ['attacker re-signs',p=>{const {integrity,...body}=p;const {privateKey}=generateKeyPairSync('ed25519');return sealSyntheticTransfer(body,{app:'doom',generation:1,keyId:'ske-fixture-1'},privateKey)}],
 ['forged hash with recomputed attacker signature',p=>{
   const {integrity,...body}=p;
   body.summary='Altered summary and hash';const [domain,,locale,jurisdiction,context]=body.canonicalKey.split(':');
   body.contentHash=canonicalDigest(JSON.stringify({canonicalKey:body.canonicalKey,domain,locale,jurisdiction,context,summary:body.summary,claims:body.claims,attribution:body.attribution,synthetic:true}));
   const {privateKey}=generateKeyPairSync('ed25519');return sealSyntheticTransfer(body,{app:'doom',generation:1,keyId:'ske-fixture-1'},privateKey)
 }]
 ];
 let count=0;
 for(const [name,mutate] of attacks){const s=S();s.mutate(r=>({...r,item:mutate(r.item)}));expect(s.c.importOne(s.get).state==='held'&&s.c.preview().length===0&&s.c.status().staged===0,name);count++;}
 const s=S();expect(s.c.importOne(s.get).state==='staged','valid signed transfer');count++;
 const missing=S();expect(missing.makeUntrustedConsumer(null).importOne(missing.get).state==='held','missing trust anchor');count++;
 const wrong=S();expect(wrong.makeUntrustedConsumer({keyId:'ske-fixture-1',publicKey:generateKeyPairSync('ed25519').publicKey}).importOne(wrong.get).state==='held','wrong trust anchor');count++;
 const wrongType=S();expect(wrongType.makeUntrustedConsumer({keyId:'ske-fixture-1',publicKey:generateKeyPairSync('x25519').publicKey}).importOne(wrongType.get).state==='held','wrong key type');count++;
 const keySwap=S();keySwap.mutate(r=>{const {integrity,...body}=r.item;return {...r,item:{...body,integrity:{...integrity,publicKey:'attacker-key'}}}});expect(keySwap.c.importOne(keySwap.get).state==='held','response cannot choose key');count++;
 // Even a valid signature from a trusted fixture key cannot excuse a wrong canonical content digest.
 const keys=generateKeyPairSync('ed25519'), scope={app:'doom',generation:1,keyId:'fixture-hash-check'};
 const payload={canonicalKey:'science:fixture:en-AU:global:general',revisionId:'a'.repeat(64),contentHash:'b'.repeat(64),evidenceHash:'c'.repeat(64),summary:'Unbound content',claims:[{proposition:'Synthetic assertion',locator:'fixture:1',uncertainty:'Fixture only',sourceUri:'https://example.invalid/source',rightsId:'rights-a',proofHash:'d'.repeat(64)}],attribution:'Synthetic credit',validUntil:101000,synthetic:true,publishable:false};
 const signature=sign(null,Buffer.from(JSON.stringify({contract:'ske-synthetic-transfer-v1',...scope,payload}),'utf8'),keys.privateKey).toString('hex');
 const forged={...payload,integrity:{contract:'ske-synthetic-transfer-v1',...scope,signature}};
 expect(verifySyntheticTransfer(forged,scope,keys.publicKey)===null,'trusted signature cannot override canonical digest');count++;
 let issuerRejected=false;try{sealSyntheticTransfer(payload,scope,keys.privateKey)}catch{issuerRejected=true}expect(issuerRejected,'issuer refuses mismatched canonical digest');count++;
 expect(count===25,'case count');
 console.log('SKE-TGS-002 GO 01 adversarial transfer: '+count+'/25 PASS');
});
