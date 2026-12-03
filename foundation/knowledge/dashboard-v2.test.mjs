import {test} from 'node:test';
import {createDashboardV2} from './dashboard-v2.mjs';
function dashboardV2Cases(make){
 const head="a".repeat(40),counts={acquisition:25,verification:28,green:28,graph:30,doom:28,dashboardV1:12,lifecycle:1,transferIntegrity:25,sqlParity:3,durableAcquisition:36,durableVerification:31,durableGraph:33,durableRevocation:33,gateway:49,durableDoom:30,dashboardV2:16};
 const ci={head,observedAt:100,foundation:"success",defence:"success",postgres:"success",foundationRunId:1,defenceRunId:2,suites:Object.entries(counts).map(([name,total])=>({name,total,passed:total}))};
 const i={candidateHead:head,ci,observedAt:100,foundation:{bytes:2632420499,observedAt:99,hostCapacityBytes:null,availableCompute:null,knowledgeSchemaExists:false},benchmark:null,developmentStages:9,productionInventory:null,releaseHolds:["SKE-T1-001"]};
 const names=[];const check=(x,n)=>{if(!x)throw Error(n);names.push(n)},reject=(f,n)=>{let ok=false;try{f()}catch{ok=true}check(ok,n)};
 check(make(i).engineering.internalCases.passed===408,"both sprint counts plus v2");
 check(make({...i,ci:{...ci,suites:ci.suites.map(s=>s.name==="dashboardV2"?{...s,passed:null}:s)}}).engineering.internalCases.passed===392,"prior verified baseline 392");
 check(make(i).engineering.state==="offline-accepted"&&make(i).productionState==="HOLD","offline not release");
 check(make({...i,candidateHead:"b".repeat(40)}).engineering.state==="not-certified","exact head mismatch");
 check(make({...i,observedAt:86400101}).engineering.state==="not-certified","stale evidence");
 check(make({...i,ci:{...ci,defence:"pending"}}).engineering.state==="not-certified","pending Defence");
 check(make({...i,ci:{...ci,postgres:"failure"}}).engineering.state==="not-certified","failed SQL");
 reject(()=>make({...i,ci:{...ci,suites:ci.suites.slice(0,-1)}}),"missing suite");
 reject(()=>make({...i,ci:{...ci,suites:[...ci.suites.slice(0,-1),ci.suites[0]]}}),"duplicate suite");
 reject(()=>make({...i,productionInventory:1000000}),"no fabricated knowledge");
 reject(()=>make({...i,foundation:{...i.foundation,hostCapacityBytes:8000000000}}),"no inferred allocation");
 reject(()=>make({...i,releaseHolds:[]}),"holds cannot disappear");
 check(make(i).benchmark===null,"unmeasured scale unknown");
 const b={head,runId:1,fixture:"simplified-unlogged-canonical-pin",stages:[{records:5000,totalBytes:3000000,indexBytes:500000}],stopReason:"resource-bound"};
 check(make({...i,benchmark:b}).benchmark.maxMeasuredRecords===5000&&!make({...i,benchmark:b}).benchmark.completeVerifiedScale,"simplified benchmark not verified scale");
 reject(()=>make({...i,benchmark:{...b,stages:[{records:1000000,totalBytes:1,indexBytes:0}]}}),"invalid skipped scale stage");
 check(make(i).spend.incrementalHostedCost===null,"no invented costs");
 return names;
}
test('SKE TGS-002 dashboard reconciliation',()=>{const names=dashboardV2Cases(createDashboardV2);if(names.length!==16)throw Error('case count');console.log(names.join('\n'));console.log('SKE-TGS-002 GO 09 dashboard: '+names.length+' cases PASS')});
