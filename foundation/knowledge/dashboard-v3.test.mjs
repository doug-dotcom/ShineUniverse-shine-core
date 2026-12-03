import {test} from 'node:test';
import {createDashboardV3} from './dashboard-v3.mjs';
test('SKE final evidence contract',()=>{
 const head='a'.repeat(40),counts={acquisition:25,verification:28,green:28,graph:30,doom:28,dashboardV1:12,lifecycle:1,transferIntegrity:25,sqlParity:3,durableAcquisition:36,durableVerification:31,durableGraph:33,durableRevocation:33,gateway:49,durableDoom:30,dashboardV2:16};
 const baseline={candidateHead:head,ci:{head,observedAt:100,foundation:'success',defence:'success',postgres:'success',foundationRunId:1,defenceRunId:2,suites:Object.entries(counts).map(([name,total])=>({name,total,passed:total}))},observedAt:100,foundation:{bytes:2632420499,observedAt:99,hostCapacityBytes:null,availableCompute:null,knowledgeSchemaExists:false},benchmark:null,developmentStages:10,productionInventory:null,releaseHolds:['SKE-T1-001']};
 const f={head,runId:1,lifecycleCases:6,dashboardCases:5};let count=0;
 const check=(b,n)=>{if(!b)throw Error(n);count++;console.log('PASS '+n)};
 const out=createDashboardV3({baseline,finalAcceptance:f});
 check(out.engineering.internalCases.passed===419&&out.engineering.internalCases.total===419,'final combined native counts');
 check(out.engineering.state==='offline-accepted'&&out.productionState==='HOLD'&&out.knowledge.verifiedProductionConcepts===null,'engineering does not authorise production');
 const pending=createDashboardV3({baseline,finalAcceptance:{...f,lifecycleCases:null,dashboardCases:null}});
 check(pending.engineering.internalCases.passed===408&&pending.engineering.internalCases.unknown===11&&pending.engineering.state==='not-certified','pending evidence not counted');
 check(createDashboardV3({baseline,finalAcceptance:{...f,runId:3}}).engineering.state==='not-certified','foreign CI run not accepted');
 check(createDashboardV3({baseline:{...baseline,developmentStages:9},finalAcceptance:f}).engineering.state==='not-certified','incomplete sprint not certified');
 console.log('SKE-TGS-002 GO 10 dashboard: '+count+' cases PASS');
});
